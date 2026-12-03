# Runbook: launch day and incidents

Production is the `medicareguide` Worker at https://medicareguide.coeurnix.workers.dev (until a custom domain is
added). Its D1 database already has the app tables (migrations 0001–0005) and the data release `20261202-0915`
(the same build as preview). Its Turnstile widget ("MediCarol") already accepts that hostname. Email sends from
`carol@medicarol.coeurnix.party` with "Email preview" off.

## Launch day

Only after the open items in `docs/LAUNCH_CHECKLIST.md` are done or accepted.

1. On the commit you will launch: `npm run check`, then `npm run deploy:preview` and `npm run smoke` (preview).
2. Secrets (OpenAI private-data key, a new hash salt, Turnstile secret, service token, all from `.env`):
   `npm run secrets:production -- --confirm-launch`
3. Deploy: `npm run deploy:production -- --confirm-launch`
4. Smoke test (includes about a minute of voice): `npm run smoke -- --base https://medicareguide.coeurnix.workers.dev`
5. In a browser: ask one question, then "Email this conversation" to an Outlook or Hotmail address and to Gmail.
   Check both arrive in the inbox.
6. For the first hours, watch Workers Logs (dashboard → Workers → medicareguide → Logs) for `api_error`,
   `email_error`, `budget_high` and `budget_exhausted`.

If the data is rebuilt later: `npm run data -- release --env production` (validates, archives, loads, and records
a rollback bookmark in `data/manifests/`).

## Incidents

Changes made in the dashboard (Workers → medicareguide → Settings → Variables) take effect at once but are
overwritten by the next deploy, so also change `wrangler.jsonc`.

| Problem | Do this |
|---|---|
| Stop all AI (chat, voice, read-aloud) | Set `KEY_PROFILE` to `off`. On production hostnames every AI request then gets a 503 and the app shows an error. |
| Stop email | Set `EMAIL_ENABLED` to `false`; the option disappears from the app. |
| Switch voice backend | `VOICE_BACKEND` = `openai` (GPT-Live + Sol) or `gemini` (Gemini Live). Gemini needs the `GEMINI_API_KEY` secret, migration 0005 and the Gemini items in LAUNCH_CHECKLIST.md. |
| Gemini web searches misbehaving or over quota | Set `GEMINI_SEARCH` to `off` (new voice conversations stop searching), or lower `DAILY_GLOBAL_SEARCHES`. |
| Costs climbing | The OpenAI and Google projects' spending limits are the hard stop. To slow use first: set a service-wide cap (`DAILY_GLOBAL_TOKEN_BUDGET`, `DAILY_GLOBAL_VOICE_MINUTES`, `DAILY_GLOBAL_SPEECH_CHARS`; unset by default) or lower the per-visit ones (`DAILY_CLIENT_*`). |
| OpenAI key exposed or abused | Rotate it in the OpenAI project, put the new one in `.env` as `OPENAI_PRIVATE_DATA_API_KEY`, then `node scripts/secrets.mjs production --confirm-launch --only OPENAI_API_KEY`. |
| A deploy broke something | `npx wrangler deployments list`, then `npx wrangler rollback <version-id>`. |
| Bad data release | `npm run data -- rollback --env production --bookmark <bookmark>` (each release's bookmark is in its manifest). |
| Bots getting through | Turnstile dashboard: switch the widget from invisible to managed; lower the visit cap per network. |
| A wrong or harmful answer reported | Ask for the downloaded or emailed transcript (it has the sources), fix the procedure, brief or must-cover text, and add an evaluation case for it. |

Phone numbers in the app (SHIBA 1-800-722-4134, Medicare 1-800-633-4227) should be re-checked each fall with the
new SHIBA guide.
