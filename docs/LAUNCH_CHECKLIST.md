# Launch checklist

Production (`medicareguide` Worker, private key) is deployed only when every item is done or explicitly accepted
by the project owner. Launch-day steps and incident responses: [RUNBOOK.md](RUNBOOK.md). `npm run secrets:production` and `npm run deploy:production` refuse to run without
`--confirm-launch`.

## AI provider and privacy

- [ ] Private OpenAI project: data sharing for training **off**; verify in the org's data controls.
- [ ] Apply for **Zero Data Retention** for `/v1/responses`, `/v1/live/sessions`, and the Realtime endpoint used
      for read-aloud; record the approval and its limitations. If not approved, update the privacy notice to state
      the 30-day abuse-monitoring retention.
- [ ] Decide on a **BAA** with OpenAI (and whether MediCarol's role requires one). Get legal review.
- [ ] Confirm `gpt-6.2-sol` (or `gpt-6.2-sol-healthcare`), `gpt-live-1.1`, and `gpt-realtime-2.1-mini` are allowed
      under the private project's policies and ZDR terms.
- [ ] Set production spend limits and alerts in the OpenAI project; review Worker daily budgets in `wrangler.jsonc`.
- [ ] Privacy notice reviewed by counsel; publish `docs/PRIVACY.md` contents on the site.
- [ ] Oregon Consumer Privacy Act (ORS 646A.570+) applicability review — likely exempt as a nonprofit/low volume,
      but health data is "sensitive data"; document the conclusion.
- [ ] Cloudflare: confirm Workers Logs never include bodies (they don't by code); set log retention.
- [ ] (Not in use: voice stays GPT-Live + Sol, DECISIONS #33.) **Only if Gemini voice is used with real people** (`VOICE_BACKEND=gemini`, or testers using `?voice=gemini`
      on preview): confirm `GEMINI_API_KEY` belongs to a Google project with billing enabled (paid tier: not used to
      improve Google's products; the free tier is); review Google's abuse-monitoring retention and whether zero data
      retention is available; decide whether Grounding with Google Search stays on (`GEMINI_SEARCH`), review Google's
      grounding terms (including how search suggestions must be displayed), and reconcile it with the promise that
      Carol answers from official sources; have counsel review the in-app notice (`PRIVACY_GEMINI` in
      `src/web/sheets.tsx`); set the secret (`node scripts/secrets.mjs production --confirm-launch --only GEMINI_API_KEY`).
- [x] Until launch, production's settings mirror preview's (owner, 2026-12-02). Gemini voice is off in both
      (`VOICE_BACKEND=openai`, `VOICE_BACKEND_SWITCH=false`, `GEMINI_SEARCH=off`; no `GEMINI_API_KEY` secret on either
      Worker). Migration 0005 is applied to both.

## Insurance, counseling, and AI rules

- [ ] **Oregon Division of Financial Regulation**: confirm that free, impartial plan comparison with no
      solicitation, commission, or enrollment does not require an insurance producer license (ORS 744.053
      "transacting insurance"). Get the answer in writing.
- [ ] **Name check for "MediCarol"**: trademark search (USPTO and Oregon) and confusion review (e.g., California's Medi-Cal); register the domain.
- [ ] Confirm the name/branding doesn't imply government affiliation (CMS marketing/name rules; avoid "Medicare"
      confusion). Disclaimer added to the privacy page and the transcript email (2026-12-02): "not connected with or
      endorsed by the U.S. government, the Centers for Medicare & Medicaid Services, or Oregon SHIBA". Counsel to
      confirm whether it should also appear on the welcome page.
- [ ] **SHIBA** relationship: inform/ask Oregon SHIBA about referrals; confirm phone numbers and referral wording.
- [ ] AI disclosure: Carol introduces herself as an AI (done); review any Oregon or federal AI-disclosure rules
      in effect at launch (e.g., chatbot disclosure laws).
- [ ] Accessibility: WCAG 2.2 AA audit with a screen reader (VoiceOver iOS, TalkBack, NVDA) and at 200% zoom.
- [ ] Spanish content review by a fluent reviewer familiar with Medicare terminology.
- [ ] Shared computers: ask "Remember me on this device?" (or "Use once") when Carol first saves a personal detail,
      and test that a library-computer user can choose a temporary session unaided (external evaluation, medium).
- [ ] Usability test with first-time chat users: visible "Send" label; for people who chose Type, a smaller Talk
      button (external evaluation, design notes). Include keyboard, screen-reader and magnification users.
- [ ] Volunteer adviser sign-off on the latest evaluation report (`npm run evals`), including confirming each case's
      expectations (`- reviewed:` in the case; see evals/README.md).
- [ ] Adviser review of `counseling/must-cover.md` (30 exact rule statements, English and Spanish). Re-verify it
      each fall when SHIBA publishes its new Oregon guide, and run `npm run check:sources` after each data build.
- [ ] Adviser review of the topic briefs in `counseling/briefs/` (8 files of sourced reference notes). Re-verify
      each fall alongside the must-cover list; `npm run data -- facts` warns when a figure for the new year is missing.

## Abuse and cost protection

- [x] **Cloudflare Turnstile** (invisible) before a visit's first request; budgets per visit (2026-12-01). The widget
      already allows `medicareguide.coeurnix.workers.dev` (checked 2026-12-02); add the custom domain when it exists.
- [x] Server-side voice accounting and 20-minute cap (Durable Object monitor), signed read-aloud (2026-12-01).
- [x] Production D1 migrations 0001–0004 applied (2026-12-02).
- [ ] Production deploy (RUNBOOK.md, launch day): `npm run secrets:production -- --confirm-launch`,
      `npm run deploy:production -- --confirm-launch`, then `npm run smoke -- --base <production URL>`.
- [ ] WAF rate limiting rule for `/api/*` in addition to the Worker rate-limit bindings.
- [x] Transcript email sending domain `medicarol.coeurnix.party` enabled for Cloudflare Email Sending, DNS records
      created (2026-12-02). Email on for preview.
- [x] **Email preview** turned off for `medicarol.coeurnix.party` (2026-12-02), so Cloudflare doesn't store message
      bodies. A test from preview reached Gmail's inbox (not spam). `EMAIL_ENABLED` is `"true"` everywhere.
- [ ] On launch day, email a test transcript to an Outlook address (RUNBOOK.md step 5).
- [ ] Adviser: review counselor mode (`counseling/counselor-mode.md`) with a SHIBA counselor.
- [ ] Re-test the provider directories each plan year (`NETWORK_LIVE=1 npx vitest run test/networks-live.test.ts`);
      add organizations whose public directories become reachable (Centene/Wellcare, PacificSource, Regence, Kaiser,
      ATRIO, Aetna).
- [ ] **Spending limits in the providers' projects are the hard stop**: no service-wide daily caps in the Worker
      since 2026-12-02 (owner). Confirm the OpenAI project's budget and the Google project's budget (Gemini voice,
      Search) are set, with alerts at 50% and 80%. The Worker still logs `budget_high` / `budget_exhausted` for any
      optional service-wide cap set during an incident, and for the email and web-search caps.
- [ ] Budgets: reserve capacity atomically (conditional upsert) and reconcile after each answer. Per visit on
      production (2026-12-02): 2,000,000 token units and 90 voice minutes a day. Lower the preview per-visit budgets
      again before inviting the public (raised for development on 2026-12-01).
- [x] Prompt caching re-checked 2026-12-02: 92% of input tokens cached across the evaluation; a typical answer costs
      about 9,600 budget units, so a visit's daily budget allows about 200 typed answers. Re-check after any model
      change (DECISIONS #21).

## Data

- [x] Production D1 loaded with validated release `20261202-0915` (2026-12-02; same build as preview's 20261201-1712).
- [ ] Scheduled refresh owner and cadence agreed (see DATA_SOURCES.md).
- [x] Data licensing notices on the privacy page (NLM's RxNorm attribution and disclaimer; CMS and NPPES public data) (2026-12-02).

## Operations

- [ ] Custom domain; HSTS. (CSP, frame denial and Permissions-Policy are in `public/_headers`; re-test after UI changes.)
- [x] Incident plan: RUNBOOK.md (stop AI or email, lower budgets, rotate the key, roll back a deploy or data) (2026-12-02).
- [ ] Revoke the retired development (unprotected) key; nothing uses it since 2026-12-01.
- [x] Carol's designed voices exist in the private project (2026-12-01); recreate them if the key's project changes.
