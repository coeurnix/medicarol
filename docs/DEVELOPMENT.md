# Development

How to run, test, deploy and update MediCarol. For how it is built, see [ARCHITECTURE.md](ARCHITECTURE.md); for
day-to-day operations and incidents, [RUNBOOK.md](RUNBOOK.md).

## How it fits together

```
Browser (Preact PWA)                 Cloudflare Worker                         OpenAI
 ─ chat UI, voice, photos     ─►  /api/chat  ── Carol agent loop ──────────►  Sol 6.2 (Responses API, store:false)
 ─ encrypted local profile          │   tools: plan search, drug costs,
 ─ read-aloud player                │   knowledge search, assistance screen,
                                    │   provider directory check
                              ─►  /api/speech  (Realtime mini, verbatim) ─►  GPT-Realtime 2.1 Mini
                              ─►  /api/voice/session (SDP broker) ────────►  GPT-Live 1.1 (WebRTC, client delegation)
                              ─►  /api/voice/live (WebSocket relay) ──────►  Gemini 4 Live (VOICE_BACKEND=gemini;
                                    │   same tools; Luna summarizes/checks        Carol talks directly, no Sol)
                              ─►  /api/email (signed answers only) ───────►  Cloudflare Email Service
                                    │
                                    ▼
                                  D1 (SQLite): plans, benefits, formularies, drug prices, pharmacies,
                                  providers, documents + FTS5, official figures — built by the data pipeline
```

## Repository

| Path | What |
|---|---|
| `src/web/` | The app: chat, voice client, read-aloud, profile storage, summary, email |
| `src/worker/` | API Worker: agent loop, tools, speech relay, voice broker, email, abuse and cost guards |
| `src/shared/` | Types and speech text shared by both |
| `counseling/` | Carol's persona, counseling procedures, must-cover rules and topic briefs (Markdown, reviewable by advisers) |
| `pipeline/` | Data admin CLI: discover, fetch, build, validate, release, roll back |
| `facts/` | Official yearly figures with the exact quote that proves each one |
| `evals/` | Synthetic beneficiary cases, runner, and adviser report |
| `migrations/` | App tables in D1 (usage counters only) |
| `data/manifests/` | One record per data release: sources, row counts, validation, rollback bookmark |

## Setup

Requirements: Node 24+, [uv](https://docs.astral.sh/uv/), a Cloudflare account on Workers Paid (`wrangler login`),
and a `.env` file (never committed) with `OPENAI_PRIVATE_DATA_API_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` and
`SERVICE_TOKEN`.

Transcript email uses Cloudflare Email Service: the sender (`EMAIL_FROM`), reply-to address and `EMAIL_ENABLED` are
in `wrangler.jsonc`; the sending domain is set up once with `npx wrangler email sending enable <domain>`, with
"Email preview" turned off in the dashboard.

```sh
npm install
npm run secrets:preview         # preview Worker secrets + local .dev.vars
npm run db:migrate:local
npm run dev                     # http://localhost:5173 (chat needs data, so test chat on preview)
npm run check                   # typecheck + unit tests
npm run db:migrate:preview      # apply new D1 migrations before deploying
npm run deploy:preview          # https://medicareguide-preview.coeurnix.workers.dev
npm run smoke                   # browser smoke tests against the preview (includes ~1 min of voice)
npm run evals                   # synthetic beneficiaries → evals/results/<run>/report.md
npm run evals -- --backend gemini --input audio --repeat 2   # the same cases as Gemini voice conversations
uv run evals/compare.py evals/results/<run A> evals/results/<run B>   # accuracy, cost per conversation, latency
npm run smoke -- --gemini --only Gemini   # browser test of Gemini voice with a synthetic spoken question
```

Voice: `VOICE_BACKEND` in `wrangler.jsonc` chooses GPT-Live + Sol (`openai`) or Gemini Live (`gemini`); preview
also accepts `?voice=gemini` on the page. Gemini needs `GEMINI_API_KEY` in `.env` (set it on a Worker with
`node scripts/secrets.mjs preview --only GEMINI_API_KEY`). See ARCHITECTURE.md, "Voice conversations".

Production is deployed only at launch: `npm run secrets:production -- --confirm-launch` and
`npm run deploy:production -- --confirm-launch` (see [RUNBOOK.md](RUNBOOK.md)).

## Data

```sh
npm run data -- discover          # find the newest files for each source and plan year
npm run data -- fetch             # download what changed
npm run data -- build             # normalize into data/build/medicareguide.sqlite (~22 min)
npm run data -- docs              # rebuild only the knowledge documents and facts (~1 min)
npm run data -- validate          # checks: coverage, drops vs last release, spot checks
npm run data -- release --env preview --notes "December refresh"
npm run data -- status
npm run data -- rollback --env preview --bookmark <bookmark from the manifest>
npm run check:sources             # every source cited in counseling/ exists in the build
```

`npm run data -- update` runs discover → fetch → build → release. The recommended schedule is in
[DATA_SOURCES.md](DATA_SOURCES.md).

## Contributing

- Commits carry the maintainers' authorship only (no AI co-author trailers; see DECISIONS #31).
- Changes to Carol's behavior go in `counseling/` and are checked with `npm run evals`; record notable choices in
  [DECISIONS.md](DECISIONS.md).
- Never commit `.env`, `.dev.vars` or anything with real personal information.
