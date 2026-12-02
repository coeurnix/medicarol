# MediCarol: Your Medicare Guide

Free, independent, open-source help understanding Medicare — starting with Oregon.

People talk or type with **Carol**, an AI assistant that explains Medicare in plain English or Spanish, compares
Medicare Advantage, Part D, and Medigap options using official public data, estimates drug costs, screens for help
paying costs, explains letters and appeals, and refers people to Oregon SHIBA for free one-on-one counseling.
Carol is clearly an AI; MediCarol sells nothing, takes no commissions, shows no ads, and never enrolls anyone.

> **Status: preparing to launch.** The preview runs with the private-data API key, Turnstile, and server-side cost
> controls. Production is deployed once [docs/LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md) is complete.

## How it works

```
Browser (Preact PWA)                 Cloudflare Worker                         OpenAI
 ─ chat UI, voice, photos     ─►  /api/chat  ── Carol agent loop ──────────►  Sol 6.2 (Responses API, store:false)
 ─ encrypted local profile          │   tools: plan search, drug costs,
 ─ read-aloud player                │   knowledge search, assistance screen
                              ─►  /api/speech  (Realtime mini, verbatim) ─►  GPT-Realtime 2.1 Mini
                              ─►  /api/voice/session (SDP broker) ────────►  GPT-Live 1.1 (WebRTC, client delegation)
                                    │
                                    ▼
                                  D1 (SQLite): plans, benefits, formularies, drug prices, pharmacies,
                                  providers, documents + FTS5, official figures — built by the data pipeline
```

- **No web search during counseling.** Every fact comes from a local knowledge base built from CMS, Medicare.gov,
  SHIBA, OHA, Federal Register, RxNorm and NPPES, with provenance and dates, cited in each answer.
- **Deterministic math.** Plan filtering and the Part D cost simulation (deductible, tiers, insulin cap,
  out-of-pocket cap, Extra Help) are ordinary tested code — the model never does arithmetic on its own.
- **One counselor for typing and talking.** Voice runs on GPT-Live, which delegates every substantive request to
  the same agent; the spoken answer is derived from the written one and read verbatim.
- **No accounts, no server-side records.** The person's facts live encrypted in their browser; they can review,
  correct, export, import, or erase them.
- **For people and for counselors.** Carol can talk with a person about their own Medicare, or with a counselor
  (SHIBA volunteer, social worker) about a client, without keeping anything about the client.
- **Networks from the plans themselves.** For UnitedHealthcare, Humana and Devoted plans, Carol checks the plan's
  public provider directory (CMS-required FHIR API) for whether a doctor is listed.
- **Email a copy.** People can email themselves the whole conversation with its sources (sent from a configurable
  mailbox over SMTP; off until a mailbox password is set).

More: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/PRIVACY.md](docs/PRIVACY.md) ·
[docs/DATA_SOURCES.md](docs/DATA_SOURCES.md) · [docs/DECISIONS.md](docs/DECISIONS.md) ·
[evals/README.md](evals/README.md)

## Repository

| Path | What |
|---|---|
| `src/web/` | The app: chat, voice client, read-aloud, profile storage, summary |
| `src/worker/` | API Worker: agent loop, tools, speech relay, voice broker, abuse/cost guards |
| `src/shared/` | Types and speech text shared by both |
| `counseling/` | Carol's persona and counseling procedures (Markdown, reviewable by advisers) |
| `pipeline/` | Data admin CLI: discover, fetch, build, validate, release, roll back |
| `facts/` | Official yearly figures with the exact quote that proves each one |
| `evals/` | Synthetic beneficiary cases, runner, and adviser report |
| `migrations/` | App tables in D1 (usage counters only) |

## Development

Requirements: Node 24+, [uv](https://docs.astral.sh/uv/), a Cloudflare account (`wrangler login`), and `.env` with
`OPENAI_PRIVATE_DATA_API_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET` and `SERVICE_TOKEN` (never committed).
Optional: `SMTP_PASSWORD` (for Gmail, an app password of the `EMAIL_FROM` account in `wrangler.jsonc`) turns on
transcript email; set it alone with `node scripts/secrets.mjs preview --only SMTP_PASSWORD`.

```sh
npm install
npm run secrets:preview         # preview Worker secrets + local .dev.vars
npm run db:migrate:local
npm run dev                     # http://localhost:5173
npm run check                   # typecheck + unit tests
npm run db:migrate:preview      # apply new D1 migrations before deploying
npm run deploy:preview          # https://medicareguide-preview.coeurnix.workers.dev
npm run smoke                   # browser smoke tests against the preview (includes ~1 min of voice)
npm run evals                   # synthetic beneficiaries → evals/results/<run>/report.md
```

### Data

```sh
npm run data -- discover          # find the newest files for each source and plan year
npm run data -- fetch             # download what changed
npm run data -- build             # normalize into data/build/medicareguide.sqlite
npm run data -- validate          # checks: coverage, drops vs last release, spot checks
npm run data -- release --env preview --notes "December refresh"
npm run data -- status --env preview
npm run data -- rollback --env preview --release <id>
```

`npm run data -- update` runs discover → fetch → build → validate. Recommended schedule is in
[docs/DATA_SOURCES.md](docs/DATA_SOURCES.md).

## License

Code: [GNU Affero General Public License v3.0 or later](LICENSE) (AGPL-3.0-or-later). If you run a modified
version of MediCarol as a service, the AGPL requires you to offer your users its complete source code. The app
links to its source from "Privacy and about MediCarol". Data sources keep their own terms (see docs/DATA_SOURCES.md). This product uses publicly available
data from the U.S. National Library of Medicine (NLM), National Institutes of Health, Department of Health and
Human Services; NLM is not responsible for the product and does not endorse or recommend this or any other product.
