# CLAUDE.md — Meeting Report Generator (MRG)

Context voor Claude bij het verderwerken aan dit project (bv. op een nieuwe PC). Uitgebreide technische uitleg en overnamestappen voor IT staan in `README.md`; dit bestand is de snelle werkcontext. Geen geheimen in dit bestand: enkel namen.

## Wat de app doet

Interne Winsol-tool: een meeting-transcript (Teams .vtt, .txt, .docx; plus optioneel extra documenten) wordt omgezet naar een gestructureerd verslag in NL/FR/EN/DE/ES/IT. Verslagtypes: Winsol project meeting, One-page summary, Teams meeting analysis, Chronological summary, Podcast / Training. Het verslag kan nagelezen/bewerkt worden (✏ Bewerken), geëxporteerd naar Word (.doc) en voorgelezen worden (Azure-audio, mp3). Toegang enkel na login; admins beheren gebruikers via een Excel-upload in de app. Interface-taal: NL/FR/EN/DE/ES/IT (taalkeuze linksboven, zoals Winsol-Socrates en de Presentatievertaler).

## Hoe het gebouwd is

- **Frontend:** één statische pagina, `index.html` (vanilla JS, geen framework, geen build-stap) + `styles.css` (Winsol SO!Crates-huisstijl, gedeeld met andere Winsol-apps) + `Winsol_Avatar_150px.png` + `people.json` (medewerkerslijst voor autocomplete). Bestanden worden in de browser ingelezen (mammoth, pdf.js, SheetJS, marked via CDN). Prompt-opbouw, bewerken, Word-export en audio samenvoegen gebeuren in de browser.
- **Backend:** één Cloudflare Worker, `worker.js`: login/sessies (token in header `X-Auth-Token`), doorsturen naar Anthropic (verslag, streaming; model standaard `claude-sonnet-4-6`, overschrijfbaar met variabele `CLAUDE_MODEL`; max 12.000 uitvoertokens) en naar Azure Neural TTS (alle talen, route `/tts`), admin-route `admin_upsert_users`.
- **Opslag:** enkel Cloudflare Workers KV (binding `MEETING_KV`): `user:<naam>` (gehasht wachtwoord = sha256(wachtwoord + `PASSWORD_PEPPER`), rol admin/user) en `session:<token>` (12 u, of 30 dagen met "Blijf aangemeld"). Transcripts en verslagen worden nergens bewaard.
- Limieten: transcript max 400.000 tekens; extra documenten max 60.000 tekens elk en 150.000 totaal (`buildUserMessage` in `index.html`).
- Audio: Azure-stemmen per taal staan in `VOICES` in `worker.js`; Nederlandse uitspraakcorrecties in `NL_PRONUNCIATIONS` in `index.html`. OpenAI-TTS is bewust verwijderd (OpenAI schakelt zijn TTS-modellen uit op 6 januari 2027).

## Waar de code staat

- **GitHub:** `https://github.com/Winsol-Belgie/meeting-report-generator` (branch `main`). Een `git push` publiceert de frontend automatisch via GitHub Pages op `https://winsol-belgie.github.io/meeting-report-generator/`.
- **Lokaal (OneDrive):** `C:\Users\gwennv\OneDrive - WINSOL\_Gwenn\DOCS\AI\MEETING_REPORTING`. Op een nieuwe PC: `git clone https://github.com/Winsol-Belgie/meeting-report-generator.git`.
- Verwante apps (zelfde login-/taalpatroon): `Winsol-Belgie/pptx-vertaler` (Presentatievertaler), Winsol-Socrates, Feedbackloop (lokale map `...\DOCS\AI\FEEDBACKLOOP`).

## Publiceren

- **Frontend:** `git add -A`, `git commit`, `git push`. Daarna ±1 minuut wachten en Ctrl+F5.
- **Worker** (alleen nodig bij wijzigingen in `worker.js` of `wrangler.toml`): in de projectmap `npx wrangler deploy`. De naam in `wrangler.toml` (`meeting-report-generator`) moet overeenkomen met de bestaande worker, anders ontstaat een tweede worker zonder secrets (dat is al eens misgelopen).
- **Cloudflare-account:** persoonlijk account van Gwenn (worker-URL `https://meeting-report-generator.gwenn-vanthournout.workers.dev/`, hard-coded als `WORKER_URL` in `index.html`). Op een nieuwe PC eerst `npx wrangler login`.
- **Omgevingen:** er is er maar één (productie). Geen test-/stagingworker. `wrangler dev` schrijft naar een lokale KV; gebruik `--remote` bij `wrangler kv ...`-commando's voor de echte data.
- KV-namespace-id staat in `wrangler.toml` (geen geheim).

## Geheimen en instellingen (enkel namen)

Cloudflare Worker → Settings → Variables and Secrets (niet leesbaar na instellen; opnieuw aanmaken met `npx wrangler secret put <NAAM>`):

- `ANTHROPIC_API_KEY` — console.anthropic.com
- `AZURE_SPEECH_KEY` — Azure Speech-resource (West-Europa, F0), persoonlijk Microsoft-account
- `PASSWORD_PEPPER` — wachtwoordhashes; bij verlies/wijziging moeten alle gebruikers opnieuw aangemaakt worden
- Optionele variabele: `CLAUDE_MODEL`
- Verouderd en niet meer nodig: `OPENAI_API_KEY` (mag uit Cloudflare verwijderd worden)

Gebruikersbeheer: admin uploadt in de app een Excel met kolommen USER, PW, ROLE. De eerste admin moet rechtstreeks in KV gezet worden (zie README 2.4 stap 5). Gebruik in PowerShell een JSON-bestand en `--path` (aanhalingstekens in de command line gaan verloren) en altijd `--remote`. `MRG_USERS.xlsx` bevat wachtwoorden en staat in `.gitignore`; niet in de repo zetten.

## Waar we gebleven waren (stand 10 december 2026)

Gedaan: login met token + KV, taalkeuze voor de app (6 talen), rapporttalen DE/ES/IT, stop-knop vervangt genereerknop, bewerkmodus, gebruikersbeheer-kaart voor admins, Azure-audio in alle talen (OpenAI-TTS vervangen), nieuwe uitspraaklijst voor NL, transcriptlimiet 400k tekens en uitvoer 12k tokens, documentbudget voor extra documenten, README voor IT-overdracht. Alles staat gecommit; controleer na het klonen met `git log` en `git status` of de laatste commits ("Limit reference document size in prompt") op GitHub staan.

Open punten:

1. **Audio testen in alle talen** (FR/EN/DE/ES/IT zijn nieuw via Azure; stemkeuze is een eerste gok). Fout uitgesproken Nederlandse woorden toevoegen aan `NL_PRONUNCIATIONS` (nog niet opgelost: "Kleine" → "kleie").
2. **Claude-model:** `claude-sonnet-4-6` is actief tot minstens 17 februari 2027. Opvolger `claude-sonnet-5-5` (actief tot minstens 28 september 2027): testen door `CLAUDE_MODEL` in Cloudflare te zetten. Controleer https://platform.claude.com/docs/en/about-claude/model-deprecations.
3. **Beveiliging:** `MRG_USERS.xlsx` (wachtwoorden in leesbare vorm) heeft in de git-geschiedenis gestaan. Wachtwoorden van die gebruikers wijzigen en nagaan of de repo publiek is. `people.json` (namen en functies) is publiek leesbaar via GitHub Pages als de repo/pagina publiek is.
4. **Continuïteit/IT-overdracht:** accounts (Cloudflare, Anthropic, Azure) staan op naam van Gwenn; zie README deel 2 voor het stappenplan.
5. **Feedbackloop** nog aanpassen aan de uitfasering van OpenAI-modellen (GPT-4o, GPT-4o mini, GPT-4.1, GPT-4.1 mini op 14 januari 2027; TTS-modellen op 6 januari 2027) en Sonnet 4.5 (30 november 2026 al uitgefaseerd). Daar had Claude geen toegang tot de code (map niet gekoppeld).
6. Een eventuele grotere meeting of veel extra documenten: kosten en snelheid in de gaten houden (zeer lange meeting ≈ 0,60 USD per verslag).

## Werkafspraken

- Antwoord in het Nederlands, bondig. Geen geheimen of wachtwoorden in code, docs of commits.
- Na elke wijziging in `index.html`: JavaScript-syntaxcontrole en daarna pushen. Wijzigingen in `worker.js` vereisen ook `npx wrangler deploy`.
- Houd de login-, taalkeuze- en topbar-layout identiek aan de Presentatievertaler; als daar iets verandert, hier mee aanpassen.
