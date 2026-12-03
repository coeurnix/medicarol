# MediCarol architecture

MediCarol is one Cloudflare Worker that serves a small web app and a JSON/SSE API, backed by one D1 database of public data. There are no user accounts and no server-side patient records. The person's profile lives in their browser.

```
 Browser (phone or desktop)                        Cloudflare Worker                     OpenAI
 ───────────────────────────                       ─────────────────                     ──────
 Chat UI (Preact) ── typed question ──► POST /api/chat ──► counseling agent ──────────► gpt-6.2-sol (Responses API, store:false)
   │  encrypted local profile                       │        │  tool calls (deterministic)
   │  (IndexedDB + WebCrypto)                       │        ▼
   │                                                │      D1: knowledge (FTS5), plans, benefits,
   │                                                │          formularies, pharmacy networks,
   │                                                │          drug prices, curated facts, sources
   │◄────────── SSE: status, text, sources, profile notes, done
   │
   ├─ "read aloud" ─────────────────────► POST /api/speech ──(WebSocket relay)─────────► gpt-realtime-2.1-mini (verbatim TTS)
   │◄────────── streamed PCM audio
   │
   └─ Voice mode: WebRTC ◄──SDP──► POST /api/voice/session ───────────────────────────► gpt-live-1.1 (/v1/live/sessions)
        data channel: session.delegation.created  ──► POST /api/chat (same agent)
        session.instructions.append <say>answer</say> ◄── speech text from the same answer
```

## Core principles

1. **One counseling brain.** Typed and spoken conversations both go through `POST /api/chat`, which runs the same Sol agent, tools, procedures, and profile. GPT-Live is only the voice: it hands every substantive question to the counselor through *client delegation* and then reads the counselor's answer.
2. **Same words on screen and out loud.** The spoken text is produced deterministically from the written answer (`src/shared/speech.ts`), not written separately by a model. In voice mode it is sent to GPT-Live with "read exactly" instructions. In typed mode it goes to `gpt-realtime-2.1-mini`, which reads it verbatim. Both models report transcripts of what they said. The app compares the numbers in each transcript with the written answer and records any mismatch.
3. **Deterministic code where precision matters.** Plan filtering, drug coverage checks, cost estimates, eligibility screening, ZIP→county lookups and key Medicare figures all come from SQL and TypeScript functions over D1. The model chooses which tools to call and explains the results. It is told not to state current figures from memory.
4. **Evidence with provenance.** Every knowledge chunk and data row carries a source id. Each source records its publisher, URL, plan year, publication date, retrieval date and content hash. Tool results include source ids, Carol cites them as `[S12]`, and the UI shows them as small, tappable "Sources" links.
5. **No web search at counseling time.** All knowledge is collected by the offline data pipeline (`pipeline/`) and loaded into D1. Besides OpenAI, the Worker contacts only (a) the public FHIR provider directories of a few Medicare Advantage organizations, with a clinician's NPI and a plan's CMS id (`check_provider_network`, below), and (b) Cloudflare Email Service when someone emails themselves the conversation.

## Components

| Part | Technology | Why |
|---|---|---|
| Web app | Preact + TypeScript, built with Vite and `@cloudflare/vite-plugin` | Small (≈10 kB runtime). Familiar to contributors. No CSS framework; hand-written, accessible CSS. |
| API | Cloudflare Worker (TypeScript), Workers Static Assets | One deployable unit, no servers. |
| Data | Cloudflare D1 (SQLite) with FTS5 full-text search | Structured plan data and knowledge chunks in one place; plain SQL; Time Travel restore for rollback. |
| Counselor | `gpt-6.2-sol` via the Responses API, function calling, `store:false` | Reasoning and tool use. |
| Voice conversation | `gpt-live-1.1` over WebRTC, client delegation | Natural full-duplex speech; delegation keeps one brain. |
| Read-aloud | `gpt-realtime-2.1-mini` over the Realtime WebSocket API, relayed by the Worker | The supported replacement for `/v1/audio/speech` TTS models, which shut down 2027-01-06. Verified verbatim in English and Spanish. |
| Data pipeline | Python 3.13 standard library (plus `pypdf` for PDFs), run with `uv` | Streams the multi-gigabyte CMS files and builds SQL loads for D1 without a heavy toolchain. |
| Evaluations | Python runner + Markdown case files | Cases are readable and editable by non-programmers. |

### Why not a vector database?

Initial retrieval uses D1 FTS5 (BM25). Sol writes several focused keyword queries per question, and the corpus is a curated, well-structured set of government documents. Lexical search also avoids sending user text to an embeddings endpoint and keeps the stack small. The evaluation suite measures retrieval quality. If it shows recall problems, we can add Cloudflare Vectorize with embeddings computed offline.

## The counseling agent (`src/worker/agent/`)

Each `/api/chat` request includes:
- the new message, plus any photo;
- the recent conversation turns, which the browser keeps for the current conversation only;
- the compact profile.

The Worker builds the prompt and runs the agent loop. The prompt has three parts:
- Carol's persona and rules, from `counseling/carol.md`;
- the procedures relevant to the request, from `counseling/procedures/*.md`;
- the profile, presented as data rather than instructions.

The loop allows at most 8 tool rounds. Progress is streamed to the browser as Server-Sent Events.

Tools (all read-only, deterministic, D1-backed):

| Tool | Purpose |
|---|---|
| `search_knowledge` | FTS search over Medicare/SHIBA/OHA/CMS text, filterable by plan year and language. |
| `get_medicare_facts` | Curated figures for a year: premiums, deductibles, IRMAA, Part D limits, MSP/Extra Help limits, enrollment dates. |
| `lookup_location` | ZIP → Oregon county (with multi-county ZIPs flagged). |
| `find_plans` | MA, MA-PD, PDP and SNP plans for a county and year, with premiums, deductibles, MOOP, star ratings and plan type. Reports the number matching all filters before limiting the rows shown. A special-needs-only search can filter by SNP type. |
| `get_plan_details` | Benefit details for a plan from the CMS Plan Benefit Package files. |
| `find_drug` | RxNorm name matching against a local copy of RxNorm prescribable content. |
| `check_drug_coverage` | Formulary status per plan: tier, prior authorization, step therapy, quantity limits. |
| `estimate_drug_costs` | Annual Part D cost estimate per plan, using the Part D benefit rules for the year and the applicable plan premium with or without full Extra Help. Missing prices leave the total unknown. |
| `find_pharmacies` | In-network and preferred pharmacies near a ZIP for a plan. |
| `find_providers` | NPPES lookup of Oregon clinicians and organizations. Network participation is reported as "unverified; check with the plan". |
| `screen_assistance` | Deterministic screen for Extra Help, MSP (QMB/SLMB/QI) and OHP signals from the stated income and resources. |
| `note_profile_facts` | Proposes additions or corrections to the profile. The browser shows them and the person can undo them. |

The final answer is Markdown with a short "main answer" first. Optional detail sits in a collapsible "More detail" section. Citations look like `[S12]`. Quick-reply suggestions come from a final `suggest_replies` call.

**Must cover and the completeness check.** `counseling/must-cover.md` lists, by topic, exact sourced statements of the rules a SHIBA counselor would make sure a person knows (enrollment windows, penalties, Medigap rights, how to apply for help). Carol's fixed instructions include the whole list. After each answer the Worker emits `answered` (voice reads on; nothing spoken changes after this), then `check.ts` asks a small model (`CHECK_MODEL`, default Luna) which items apply and, for each, to quote where Carol already made the point. Items with nothing to quote are added word for word, with citations and current amounts from the facts table, to the answer's "More detail" section, and the Worker sends the whole answer again as `revise`. The check never writes facts of its own, runs alongside the quick-reply call (about 1–2 s), and is skipped silently if it fails or takes more than 8 s.

**Topic briefs.** `counseling/briefs/*.md` are eight reference sheets (enrollment, changing plans, help paying, Medicare with OHP, Medigap, Medicare Advantage, Original Medicare costs, drugs), each a list of facts with their sources (`[src: id]`) and amounts as `{fact_key}` placeholders. Carol's instructions list them; the `get_topic_brief` tool returns one with amounts filled from the facts table for the requested year (a figure only published for a later year is shown with its year) and sources turned into the conversation's `[S#]` citations. Briefs give Carol a counselor's depth on a topic in one call instead of piecing it together from search fragments; search remains for anything they don't cover. Unit tests render every brief against the real facts files, and `npm run check:sources` verifies every cited source exists.

**Eval trace.** A request with `x-mg-trace: 1` *and* a valid service token (`x-mg-service`) also receives `trace` events with each tool call's arguments and (truncated) result, so the evaluation grader can see what Carol was told. Ordinary visitors can't turn it on.

## API key

- **The Worker only ever holds one OpenAI key**, in the secret `OPENAI_API_KEY`. Since 2026-12-01 that is `OPENAI_PRIVATE_DATA_API_KEY` everywhere (preview, production, local development, evaluations); the data-sharing development key is retired.
- `KEY_PROFILE` is `"private"` in every environment; any other value makes production refuse AI requests and shows a test-data banner. `scripts/secrets.mjs` sets the secrets from `.env`, so a person never pastes keys.
- Every OpenAI request sets `store:false`, and no Conversations, Files or Assistants objects are created. A daily-rotating, salted hash is sent as `safety_identifier` so OpenAI can act on abuse without learning anything about the person. Under the default policy OpenAI keeps abuse-monitoring logs for up to 30 days. Zero Data Retention needs OpenAI's approval and is listed on the launch checklist.
- The Worker never logs request or response bodies. It logs only route, status, latency, token counts and tool names.

## Browser storage

- The profile (facts only, no transcripts) is stored in IndexedDB, encrypted with AES-GCM. The encryption key is non-extractable and kept in the same IndexedDB. "Forget everything" deletes both the key and the data.
- The current conversation is kept in `sessionStorage`, so it is cleared when the tab closes.
- A person can choose "I'm using a shared computer". The profile then lives only in memory and is gone when the page closes.
- Counselor mode ("A client I counsel", chosen on the welcome page or in the menu) works the same way: the client's facts live only in memory, and "New client" clears them. The choice itself is a setting.
- Export writes a `.medicareguide` JSON file, optionally protected by a passphrase (PBKDF2 + AES-GCM). Import reads it back.

## Abuse and cost protection

- **Visits:** an invisible Cloudflare Turnstile check runs before a visit's first request; the Worker issues a signed visit token (`src/worker/visit.ts`), and budgets and rate limits belong to the visit, not the IP address. Visits started per network are capped per day. Automated tests and evaluations send `SERVICE_TOKEN` instead.
- Rate limits (Workers Rate Limiting binding) per visit: chat, speech and voice session starts.
- Daily budgets in D1, per visit and for the whole service: Sol tokens (uncached input + 4 × output), speech characters and voice seconds. When a limit is reached, Carol says so plainly and gives the SHIBA phone number.
- **Voice accounting is server-side** (`src/worker/monitor.ts`): a Durable Object per session attaches to OpenAI's sideband connection and charges the billed seconds it reports, closes the session at 20 minutes or when the budget runs out, and falls back to wall-clock charging if it can't stay attached. At most two open voice sessions per visit (`voice_sessions` in D1).
- **Read-aloud signatures** (`src/worker/speechsig.ts`): `/api/chat` signs each spoken unit of its answer; `/api/speech` speaks only signed text.
- **Email** (`src/worker/email.ts`): `/api/chat` also signs each exchange (the question as sent, the whole answer and its sources, valid 7 days). `/api/email` sends only verified exchanges, so the mailbox can't be used to send other text or links. Per visit: 3 requests a minute and 5 emails a day; 300 a day in total. Counted before sending.
- Request size limits: 4,000 characters of text, at most 40 turns of history, and photos of 1.5 MB after downscaling in the browser.
- Voice sessions use `idle_timeout_s` (60 s without speech ends the session; the browser warns at 40 s), end as soon as the page is hidden, and are capped at 20 minutes by both the browser and the monitor.

## Counselor mode

The welcome page asks who the help is for. `audience: 'counselor'` travels with each chat and voice request. The
static prompt includes `counseling/counselor-mode.md` (colleague tone, the client in the third person, next steps
and documents, never collecting client identifiers); the per-request context names the audience, the completeness
check words its additions "For your client:", and GPT-Live gets a counselor greeting and note. Evaluation cases can
set `- audience: counselor`.

## Transcript email

Sent through Cloudflare Email Service with the Worker's `send_email` binding (`EMAIL`, restricted to the sender
address). `src/worker/emailrender.ts` builds the HTML (table layout, inline styles, escaped text rebuilt from Carol's
Markdown subset, only https/tel/mailto links) and plain-text parts. Sender: `EMAIL_FROM`
(`carol@medicarol.coeurnix.party`, a subdomain onboarded with `wrangler email sending enable`, which created its
DKIM, SPF and DMARC records); replies go to `EMAIL_REPLY_TO`. No mailbox sends it, so there is no "Sent" copy.
Email is offered only when `EMAIL_ENABLED` is `"true"` and the binding and sender are configured (`/api/config` →
`email`). In local development the binding is simulated: messages are logged, not sent.

## Voice conversations: two backends

Voice uses GPT-Live + Sol; the Gemini pathway is built and evaluated but switched off (DECISIONS #33,
`evals/comparisons/2026-12-02-voice-openai-vs-gemini.md`). `VOICE_BACKEND` chooses how voice works; `/api/config` tells the browser which one (and, where
`VOICE_BACKEND_SWITCH` is `"true"`, as on preview, a page can pick with `?voice=gemini` or `?voice=openai`).

- **`openai` (default):** GPT-Live 1.1 over WebRTC listens and speaks; every substantive request is delegated by the
  browser to `/api/chat`, where Sol writes the answer, which GPT-Live reads word for word (`src/web/voice.ts`,
  `src/worker/voice.ts`, `src/worker/monitor.ts`).
- **`gemini`:** Gemini 4 Live talks with the person itself, with Carol's instructions (`DIRECT_VOICE_PROMPT`: carol.md
  without its written-answer Format section, plus `counseling/voice-direct.md` and the same procedures and must-cover
  list) and the same tools. The browser streams 16 kHz PCM over a WebSocket to the Worker (`/api/voice/live`, opened
  with a one-minute ticket from `/api/voice/session`); `src/worker/gemini/relay.ts` relays it to Gemini, runs the
  tools, and returns audio, captions and, for each finished exchange, the transcript with its sources, signed for
  email. The completeness check (Luna) adds missing must-cover points to the written transcript, as for typed answers.
  - **Cost control:** Gemini Live has no prompt caching, so each generation is billed for the whole context. When a
    generation's prompt passes `GEMINI_COMPACT_TOKENS` (24,000; the fixed instructions and tools are about 19,000),
    Luna folds older exchanges into a summary and, at the next quiet moment, the relay swaps in a fresh Gemini
    session that starts from the instructions, the summary and the last two exchanges word for word. The same swap
    handles Google's ten-minute connection limit (`goAway`).
  - **Budgets:** voice minutes from the Worker's clock (same caps as GPT-Live); Gemini tokens charged to the token
    budget at their price relative to Sol's input price; web searches capped per day (`DAILY_*_SEARCHES`).
  - **Web search:** with `GEMINI_SEARCH=on`, Gemini may use Grounding with Google Search for what MediCarol's
    sources can't cover (a local office's hours, recent news), never for Medicare rules or amounts
    (voice-direct.md); results are listed as web search results.

Evaluate either backend with the same cases: `npm run evals -- --backend gemini --input audio` speaks each of the
person's lines with a synthetic voice (`scripts/synth.mjs`); `evals/compare.py` compares accuracy, cost and latency.

## Provider network check

`check_provider_network` (`src/worker/tools/networks.ts`) asks a plan's own public Provider Directory API (FHIR R4,
Da Vinci PDex Plan-Net, required of Medicare Advantage organizations by CMS-9115-F): the clinician's
`PractitionerRole`s name their networks, the plan's `InsurancePlan` (looked up by CMS contract-plan-segment id)
names its networks, and a shared network means the directory lists the clinician for that plan. Supported:
UnitedHealthcare, Humana and Devoted (44 of about 95 Oregon 2027 Medicare Advantage plans); other plans return
"can't check" with their directory link and phone. Responses are cached (6 h providers, 24 h plans). Carol reports
what the directory lists and always says to confirm with the plan and the office.

## Data pipeline (`pipeline/`)

`npm run data -- <command>` wraps `uv run pipeline/mg.py`:

- `discover` checks each registered source (`pipeline/sources.json`) for new or revised files, using HTTP `ETag`/`Last-Modified`, content hashes and CMS index pages.
- `fetch` downloads new artifacts to `data/raw/`, keyed by content hash.
- `build` parses and normalizes into a local SQLite build (`data/build/medicareguide.sqlite`):
  - plan data is filtered to Oregon;
  - documents are chunked by heading;
  - curated facts are validated against their cited sources.
- `validate` checks row counts against the previous release, referential integrity and fact checks, and runs spot checks such as "every Oregon county has a PDP".
- `release` writes `data/releases/<id>/` with the following, then loads D1:
  - a manifest of sources, hashes and counts;
  - a diff summary;
  - the SQL load.
- `status`, `diff`, `rollback <release-id>` (re-applies an archived release, or uses D1 Time Travel).

Update cadence: see `docs/DATA_SOURCES.md`.

## Directory map

```
counseling/        Carol's voice and counseling procedures (Markdown, reviewable by counselors)
docs/              Architecture, plan, data sources, privacy, launch checklist, decisions
evals/             Synthetic beneficiary cases (Markdown) and the evaluation runner
facts/             Curated Medicare figures by year, each with a source and a verification note
migrations/        D1 schema
pipeline/          Data acquisition CLI
scripts/           Secrets setup and deployment helpers
src/shared/        Code used by both browser and Worker (speech text, types, i18n strings)
src/web/           The web app
src/worker/        The Worker: routes, agent, tools, OpenAI clients, rate limits
```
