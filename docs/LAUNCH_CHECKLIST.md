# Launch checklist

Production (`medicareguide` Worker, private key) is deployed only when every item is done or explicitly accepted
by the project owner. `npm run secrets:production` and `npm run deploy:production` refuse to run without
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

## Insurance, counseling, and AI rules

- [ ] **Oregon Division of Financial Regulation**: confirm that free, impartial plan comparison with no
      solicitation, commission, or enrollment does not require an insurance producer license (ORS 744.053
      "transacting insurance"). Get the answer in writing.
- [ ] **Name check for "MediCarol"**: trademark search (USPTO and Oregon) and confusion review (e.g., California's Medi-Cal); register the domain.
- [ ] Confirm the name/branding doesn't imply government affiliation (CMS marketing/name rules; avoid "Medicare"
      confusion — consider a disclaimer: "not connected with or endorsed by the U.S. government or Medicare").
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

- [x] **Cloudflare Turnstile** (invisible) before a visit's first request; budgets per visit (2026-12-01). Add the
      production custom domain to the "MediCarol" Turnstile widget's domains when it exists.
- [x] Server-side voice accounting and 20-minute cap (Durable Object monitor), signed read-aloud (2026-12-01).
- [ ] Production deploy: `npm run secrets:production -- --confirm-launch` (sets the OpenAI key, Turnstile secret
      and service token), `npm run db:migrate:production` (0002 voice sessions, 0003 visits, 0004 emails), then `npm run smoke --
      --base <production URL>`.
- [ ] WAF rate limiting rule for `/api/*` in addition to the Worker rate-limit bindings.
- [x] Transcript email sending domain `medicarol.coeurnix.party` enabled for Cloudflare Email Sending, DNS records
      created (2026-12-02). Email on for preview.
- [ ] Turn off **Email preview** for `medicarol.coeurnix.party` in the dashboard (Compute → Email Service → Email
      Sending → domain → Settings), so Cloudflare doesn't store message bodies. Then set `EMAIL_ENABLED` to `"true"`
      for production and apply migration 0004 (email counters). Send tests to Gmail and Outlook addresses and check
      they aren't marked as spam.
- [ ] Adviser: review counselor mode (`counseling/counselor-mode.md`) with a SHIBA counselor.
- [ ] Re-test the provider directories each plan year (`NETWORK_LIVE=1 npx vitest run test/networks-live.test.ts`);
      add organizations whose public directories become reachable (Centene/Wellcare, PacificSource, Regence, Kaiser,
      ATRIO, Aetna).
- [ ] Alerting on `usage_daily` global totals approaching budgets.
- [ ] Budgets: reserve capacity atomically (conditional upsert) and reconcile after each answer; consider an
      allowance per visit (done with Turnstile). Lower the preview budgets again before inviting the public (raised
      for development on 2026-12-01). Production voice budget: 300 minutes/day is about 15 twenty-minute
      conversations; set it from expected traffic.
- [ ] Re-check prompt caching after any model change (DECISIONS #21): `done.usage.cached` should be most of the input.

## Data

- [ ] Production D1 loaded with a validated release (`npm run data -- release --env production`).
- [ ] Scheduled refresh owner and cadence agreed (see DATA_SOURCES.md).
- [ ] Data licensing notices on the site (RxNorm/NLM attribution; CMS public domain; NPPES).

## Operations

- [ ] Custom domain; HSTS. (CSP, frame denial and Permissions-Policy are in `public/_headers`; re-test after UI changes.)
- [ ] Incident plan: how to disable AI endpoints quickly (set `KEY_PROFILE` to anything but `private` → 503).
- [ ] Revoke the retired development (unprotected) key; nothing uses it since 2026-12-01.
- [x] Carol's designed voices exist in the private project (2026-12-01); recreate them if the key's project changes.
