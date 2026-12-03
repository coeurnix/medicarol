# Privacy design

MediCarol helps people with sensitive matters — health, medicines, income — without accounts or a patient
database. This document describes what data goes where, and the controls that enforce it. The plain-language
notice shown in the app is in `src/web/sheets.tsx` (`PRIVACY`).

## Data flows

| Data | Where it goes | Kept |
|---|---|---|
| Profile ("My information": ZIP, coverage, medicines, providers, priorities, optional income) | Browser IndexedDB, AES-GCM encrypted with a non-extractable WebCrypto key; sent with each chat request so Carol doesn't ask again | Until the person removes it or chooses "Forget everything". Shared-computer mode: memory only |
| Conversation | Browser sessionStorage (this tab); recent turns sent with each request | Until the tab closes or "New conversation" |
| Conversation summary (long conversations only) | Made by the Worker from older messages (no names or ID numbers), kept in sessionStorage with the conversation and sent instead of those messages | Same as the conversation. Shared-computer mode: memory only |
| Chat request (message, recent turns, profile, optional photo) | Worker → OpenAI Responses API (`store: false`) | Not stored by MediCarol. OpenAI: see "Provider retention" |
| Voice audio (`VOICE_BACKEND=openai`, the default) | Browser ⇄ OpenAI GPT-Live over WebRTC (session created by the Worker, `store: false`) | Not stored by MediCarol |
| Voice audio (`VOICE_BACKEND=gemini`; switched off, DECISIONS #33) | Browser ⇄ Worker (WebSocket) ⇄ Google Gemini Live: the person's voice, Carol's instructions, the profile, a summary and the last few exchanges as text, tool results. The Worker holds the transcript in memory during the call (to summarize it, check answers and sign them for email) | Not stored or logged by MediCarol. Google: see "Provider retention" |
| Voice conversation text for checks and summaries (Gemini voice) | Worker → OpenAI (Luna, `store: false`): the completeness check and, in long calls, a summary of older exchanges | Not stored by MediCarol |
| Web search (Gemini voice, when `GEMINI_SEARCH=on`) | Gemini → Google Search: queries the model writes (it is told never to include personal details) | Google's grounding terms. Counted per day in `usage_daily.searches` (counts only, no queries) |
| Read-aloud text | Worker → OpenAI Realtime (out-of-band response, no conversation) | Not stored |
| Usage counters | D1 `usage_daily`: day, salted daily-rotating client hash, token/second/char counts | 14 days (daily cron) |
| Counselor mode | The client's facts are kept in memory only (like shared-computer mode); "New client" clears them | Until the page closes or "New client" |
| Network check | Worker → the plan organization's public provider directory: the clinician's NPI (public) and the plan's CMS id. Nothing about the person | Responses cached by Cloudflare for up to 24 hours |
| Transcript email (only when the person asks) | Worker → Cloudflare Email Service → the recipient's mail provider: the address they enter, their signed questions and Carol's answers | Not stored or logged by MediCarol; no mailbox keeps a sent copy. Cloudflare keeps delivery records (recipient, status) in the account's Activity log; message bodies only if "Email preview" is on (it is off). Replies go to `EMAIL_REPLY_TO` |
| Logs | Workers observability: route, status, timings, token counts, tool names; for errors only the error kind, HTTP status and provider error code (`src/worker/log.ts`) | Cloudflare log retention. **Never** request/response bodies or error message text |

## Minimization controls

- Email: sent by Cloudflare Email Service, not from a mailbox, so no "Sent" copy exists. "Email preview" is off for
  `medicarol.coeurnix.party` (turned off 2026-12-02; keep it off), so Cloudflare doesn't store message bodies; it
  keeps delivery records only. Replies to a transcript go to `EMAIL_REPLY_TO` and may quote it; the email's footer says so.
  The address and content never appear in MediCarol's logs (only the number of exchanges, timing and language).
- Names: people may tell Carol what to call them (DECISIONS #32). The name is saved only in the encrypted on-device
  profile (memory-only in counselor and shared-computer modes), sent with requests like other profile facts, and
  removable in "My information". Carol still declines Medicare and Social Security numbers and street addresses.

- Carol is instructed never to ask for Medicare or Social Security numbers, member IDs, or street addresses. She may ask,
  once and optionally, what the person likes to be called.
- The Worker rejects profile updates whose values look like an SSN or Medicare Beneficiary Identifier
  (`src/worker/tools/index.ts`), so they can't be saved even if a person types one.
- Photos are re-encoded in the browser (EXIF/GPS removed, max 1600 px); Carol is told not to repeat ID numbers it sees.
- Location is a ZIP code and county only. Pharmacy proximity uses ZIP areas, not addresses.
- Client identifiers for rate limits and budgets are `SHA-256(secret salt | date | visit id)` when Turnstile is on,
  otherwise `SHA-256(secret salt | date | IP)`; truncated and rotated daily.
- `safety_identifier` sent to OpenAI is that same daily-rotating hash.

## API key (private-data project only)

Since 2026-12-01 (owner decision, preparing to go live) every deployment, local development and the evaluations use
only `OPENAI_PRIVATE_DATA_API_KEY`, the project without data sharing. The data-sharing development key
(`OPENAI_UNPROTECTED_API_KEY`) is retired: `scripts/secrets.mjs` refuses to configure it, and the "use made-up
information only" banner no longer shows (it still appears automatically if a deployment ever runs with a
`KEY_PROFILE` other than `private`).

1. Each Worker deployment holds exactly one OpenAI secret, `OPENAI_API_KEY`, set from `.env` by
   `scripts/secrets.mjs` (production only with `--confirm-launch`).
2. The Worker refuses AI requests if a non-preview host runs with any profile other than `private`
   (`checkKeyProfile`).
3. Evaluations use only synthetic people.

## Abuse protection that touches visitors

- **Cloudflare Turnstile** (invisible) checks that a real browser is visiting before the first request of a visit.
  The Worker then issues a visit token (a random id and an expiry, signed; kept in the tab's `sessionStorage`) and
  budgets belong to that visit instead of an IP address. Starting visits is limited per network per day (counted
  under the same daily, salted IP hash). Our own automated tests use a secret service token instead.
- **Voice sessions** are recorded in D1 (`voice_sessions`: OpenAI's session id, the daily pseudonymous client
  hash, start and end times; no content) for two weeks, to limit open sessions per visitor. A Durable Object attaches
  to OpenAI's server-side connection for each session only to read billed seconds and to close it at the 20-minute
  cap or when the budget runs out; it never reads or stores what is said.
- **Read-aloud** only speaks text the Worker signed as part of Carol's answer (HMAC), so the speech endpoint can't
  be used to synthesize arbitrary text.

## Voices

Carol's voice in voice conversations is a prompt-designed GPT-Live voice ("a warm, friendly woman in her
mid-fifties"), created in the private project. Creating voices is not covered by Zero Data Retention; the voice
descriptions contain no user data, and live speech generation itself remains ZDR-eligible. Voices are
project-scoped: if the API key moves to another project, recreate them (see `src/worker/voice.ts`).

Gemini voice conversations use preset voices from Google's library (`GEMINI_VOICE_EN`, `GEMINI_VOICE_ES`), chosen to
resemble Carol's GPT-Live voice; nothing is created or uploaded.

## Provider retention (verify before launch)

- Responses API calls set `store: false`; voice sessions set `store: false`. These stop application-state storage,
  but OpenAI's default abuse-monitoring retention (up to 30 days) still applies unless the organization has
  **Zero Data Retention** approved for these endpoints. `/v1/responses` and `/v1/live/sessions` are ZDR-eligible
  with limitations; the realtime speech endpoint must be confirmed.
- Medicare questions with medicines and conditions can be health information. MediCarol is not a HIPAA covered
  entity or business associate by default, but a BAA and ZDR give stronger assurances. Decide with counsel.
- Disabling training-data sharing on the private project is necessary but not sufficient.

- **Google (Gemini voice).** The Gemini API's paid tier does not use prompts or responses to improve Google's products;
  the free tier does. `GEMINI_API_KEY` must come from a project with billing enabled before any real person uses
  Gemini voice. Google may still keep data for a limited period for abuse monitoring, and Grounding with Google Search
  has its own retention terms; zero data retention for the Gemini API needs a separate arrangement with Google.
  Confirm the current terms before switching `VOICE_BACKEND` to `gemini` with real people.

See [LAUNCH_CHECKLIST.md](LAUNCH_CHECKLIST.md) for the actions.

## What the app must not claim

The app must not say information "never leaves your device". It says what is sent, to whom, and why.
