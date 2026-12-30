/**
 * Meeting Report Generator — Cloudflare Worker
 *
 * Secrets required (Cloudflare dashboard → Worker → Settings → Variables & Secrets):
 *   ANTHROPIC_API_KEY   — for report generation
 *   AZURE_SPEECH_KEY    — for audio (Azure Neural TTS, all languages)
 *   PASSWORD_PEPPER     — for password hashes
 * Optional variable:
 *   CLAUDE_MODEL        — overrides the default Claude model (claude-sonnet-4-6)
 *
 * Routes:
 *   POST /      → Anthropic Claude (report generation, streaming)
 *   POST /tts   → Azure Neural TTS (text-to-speech, returns mp3)
 */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Auth-Token',
};

// ── Auth ───────────────────────────────────────────────────────────
const TOKEN_KEY_PREFIX = 'session:';
const PEOPLE_KEY = 'people'; // names + roles for the participant suggestions
const SESSION_TTL_REMEMBER = 60 * 60 * 24 * 30; // 30 days
const SESSION_TTL_DEFAULT  = 60 * 60 * 12;       // 12 hours

async function sha256Hex(str) {
  const data = new TextEncoder().encode(str);
  const buf  = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map(b => b.toString(16).padStart(2,'0')).join('');
}

async function getSession(request, env) {
  const token = request.headers.get('X-Auth-Token') || '';
  if (!token) return null;
  const raw = await env.MEETING_KV.get(TOKEN_KEY_PREFIX + token);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function handleLogin(body, env) {
  const username = (body.username || '').trim();
  const password  = body.password  || '';
  const remember  = !!body.remember;
  if (!username || !password) {
    return new Response(JSON.stringify({ error: 'Username and password are required.' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  if (!env.PASSWORD_PEPPER) {
    return new Response(JSON.stringify({ error: 'PASSWORD_PEPPER not configured.' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  const userRaw = await env.MEETING_KV.get('user:' + username);
  if (!userRaw) {
    return new Response(JSON.stringify({ error: 'Unknown username or wrong password.' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  let user;
  try { user = JSON.parse(userRaw); } catch {
    return new Response(JSON.stringify({ error: 'Unknown username or wrong password.' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  const hash = await sha256Hex(password + env.PASSWORD_PEPPER);
  if (hash !== user.passwordHash) {
    return new Response(JSON.stringify({ error: 'Unknown username or wrong password.' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  const token = randomToken();
  const ttl   = remember ? SESSION_TTL_REMEMBER : SESSION_TTL_DEFAULT;
  await env.MEETING_KV.put(TOKEN_KEY_PREFIX + token, JSON.stringify({ username: user.username, role: user.role }), { expirationTtl: ttl });
  return new Response(JSON.stringify({ token, username: user.username, role: user.role }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

async function handleLogout(request, env) {
  const token = request.headers.get('X-Auth-Token') || '';
  if (token) await env.MEETING_KV.delete(TOKEN_KEY_PREFIX + token);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

export default {
  async fetch(request, env) {

    // Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: CORS });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return new Response('Invalid JSON', { status: 400, headers: CORS });
    }

    const url = new URL(request.url);

    // ── Auth routes (no session required) ─────────────────────────────
    if (body.mode === 'login')    return handleLogin(body, env);
    if (body.mode === 'logout')   return handleLogout(request, env);
    if (body.mode === 'auth_me') {
      const session = await getSession(request, env);
      return session
        ? new Response(JSON.stringify({ username: session.username, role: session.role }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ error: 'Not authenticated.' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
    }

    // ── All other routes require a valid session ───────────────────────
    const session = await getSession(request, env);
    if (!session) {
      return new Response(JSON.stringify({ error: 'Not authenticated.' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
    }

    // ── Admin: upsert users from Excel (columns USER / PW / ROLE) ─────
    if (body.mode === 'admin_upsert_users') {
      const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
      if (session.role !== 'admin') return jsonRes({ error: 'Admin only.' }, 403);
      if (!env.PASSWORD_PEPPER) return jsonRes({ error: 'PASSWORD_PEPPER not configured.' }, 500);
      const users = Array.isArray(body.users) ? body.users : [];
      if (!users.length) return jsonRes({ error: 'No users received.' }, 400);
      let updated = 0;
      const errors = [];
      for (const raw of users) {
        const username = (raw.username || '').trim();
        const password = (raw.password || '').trim();
        const role = (raw.role || '').trim().toLowerCase();
        if (!username || !password) { errors.push(`${username || '(no username)'}: username or password missing — skipped.`); continue; }
        if (role !== 'admin' && role !== 'user') { errors.push(`${username}: unknown role "${raw.role || ''}" (expected admin or user) — skipped.`); continue; }
        try {
          const passwordHash = await sha256Hex(password + env.PASSWORD_PEPPER);
          await env.MEETING_KV.put('user:' + username, JSON.stringify({ username, passwordHash, role }));
          updated++;
        } catch (err) { errors.push(`${username}: ${err.message}`); }
      }
      return jsonRes({ updated, total: users.length, errors });
    }

    // ── People list for participant suggestions (KV key "people") ─────
    if (body.mode === 'people') {
      let people = [];
      try { people = JSON.parse(await env.MEETING_KV.get(PEOPLE_KEY) || '[]'); } catch { people = []; }
      return new Response(JSON.stringify({ people }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }

    // ── Admin: replace the whole people list ─────────────────────────
    if (body.mode === 'admin_set_people') {
      const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
      if (session.role !== 'admin') return jsonRes({ error: 'Admin only.' }, 403);
      const seen = new Set();
      const people = [];
      for (const raw of Array.isArray(body.people) ? body.people : []) {
        const name = String(raw?.name ?? '').trim().slice(0, 100);
        const role = String(raw?.role ?? '').trim().slice(0, 150);
        const key = (name + '|' + role).toLowerCase();
        if (!name || seen.has(key)) continue;
        seen.add(key);
        people.push({ name, role });
      }
      if (!people.length) return jsonRes({ error: 'No names received.' }, 400);
      if (people.length > 2000) return jsonRes({ error: 'Too many names (max. 2000).' }, 400);
      await env.MEETING_KV.put(PEOPLE_KEY, JSON.stringify(people));
      return jsonRes({ saved: people.length });
    }

    // ── TTS route ──────────────────────────────────────────────────────
    if (url.pathname === '/tts') {
      if (!body.text && !body.ssmlContent) {
        return new Response('Missing text or ssmlContent', { status: 400, headers: CORS });
      }

      // All languages → Azure Neural TTS (OpenAI TTS models are retired on 2027-01-06)
      if (!env.AZURE_SPEECH_KEY) {
        return new Response(
          JSON.stringify({ error: 'AZURE_SPEECH_KEY not configured in Worker secrets.' }),
          { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } }
        );
      }
      const VOICES = {
        Dutch:   { locale: 'nl-BE', female: 'nl-BE-DenaNeural',     male: 'nl-BE-ArnaudNeural' },
        French:  { locale: 'fr-FR', female: 'fr-FR-DeniseNeural',   male: 'fr-FR-HenriNeural' },
        English: { locale: 'en-GB', female: 'en-GB-SoniaNeural',    male: 'en-GB-RyanNeural' },
        German:  { locale: 'de-DE', female: 'de-DE-KatjaNeural',    male: 'de-DE-ConradNeural' },
        Spanish: { locale: 'es-ES', female: 'es-ES-ElviraNeural',   male: 'es-ES-AlvaroNeural' },
        Italian: { locale: 'it-IT', female: 'it-IT-ElsaNeural',     male: 'it-IT-DiegoNeural' },
      };
      const v = VOICES[body.lang] || VOICES.English;
      const azureVoice = body.voice === 'male' ? v.male : v.female;
      // ssmlContent already has SSML tags; text is plain and needs escaping
      const voiceBody = body.ssmlContent
        ? body.ssmlContent
        : (body.text || '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
            .replace(/[\r\n]+/g, ' ').replace(/---+/g, '').trim();
      const ssml = `<speak version='1.0' xml:lang='${v.locale}'><voice name='${azureVoice}'>${voiceBody}</voice></speak>`;
      let azureRes;
      try {
        azureRes = await fetch('https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1', {
          method: 'POST',
          headers: {
            'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
            'Content-Type': 'application/ssml+xml; charset=utf-8',
            'X-Microsoft-OutputFormat': 'audio-16khz-128kbitrate-mono-mp3',
            'User-Agent': 'WinsolMeetingReport/1.0',
          },
          body: ssml,
        });
      } catch (err) {
        return new Response(
          JSON.stringify({ error: `Azure TTS failed: ${err.message}` }),
          { status: 502, headers: { ...CORS, 'Content-Type': 'application/json' } }
        );
      }
      if (!azureRes.ok) {
        const text = await azureRes.text();
        return new Response(
          JSON.stringify({ error: `Azure ${azureRes.status}: ${text}` }),
          { status: azureRes.status, headers: { ...CORS, 'Content-Type': 'application/json' } }
        );
      }
      return new Response(azureRes.body, { headers: { ...CORS, 'Content-Type': 'audio/mpeg' } });
    }

    // ── Anthropic route (default) ──────────────────────────────────────
    if (!body.system || !body.messages) {
      return new Response('Missing system or messages', { status: 400, headers: CORS });
    }

    let claudeRes;
    try {
      claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: env.CLAUDE_MODEL || 'claude-sonnet-4-6',
          max_tokens: 12000,
          stream: true,
          system: body.system,
          messages: body.messages,
        }),
      });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: `Fetch failed: ${err.message}` }),
        { status: 502, headers: { ...CORS, 'Content-Type': 'application/json' } }
      );
    }

    if (!claudeRes.ok) {
      const text = await claudeRes.text();
      return new Response(text, {
        status: claudeRes.status,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    return new Response(claudeRes.body, {
      headers: {
        ...CORS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
      },
    });
  },
};
