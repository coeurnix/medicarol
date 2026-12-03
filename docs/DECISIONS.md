# Decisions

Short records of choices that shape the project. Newest last.

### 1. Cloudflare Workers + Static Assets + D1, one Worker per environment
Matches the brief. The app and API share an origin (no CORS). D1 holds both the read-only knowledge base (replaced
per release) and tiny app tables (usage counters). Preview and production are separate Workers with separate
databases, keys, and rate-limit namespaces.

### 2. Two OpenAI keys, separated by deployment — not by content inspection
Each deployment holds one key; production refuses to run unless `KEY_PROFILE=private`. Preview uses the
unprotected development key with a "no real information" banner. Per the project owner, pre-launch development
uses only the unprotected key, and (2026-12-01) the preview's access code was removed so the team can share it
easily; it can be re-enabled with `npm run secrets:preview -- --access-code`. See PRIVACY.md. **Superseded by #27:**
since 2026-12-01 every environment uses only the private-data key.

### 3. Responses API with `store:false` and encrypted reasoning
No server-side conversation state. Reasoning items are carried between tool rounds with
`include: ["reasoning.encrypted_content"]`. History is sent by the browser (trimmed by the Worker).

### 4. Carol's knowledge = local data + tools, no web search
Retrieval uses D1 FTS5 (BM25) over chunked official documents, plus structured tables for plans and drugs.
Numbers come from `facts/` (quote-verified) and datasets. All tools return source ids; answers cite [S#].

### 5. Deterministic Part D estimator
`src/worker/tools/partd-calc.ts` simulates month by month: deductible, tier copay/coinsurance by channel and days
supply, insulin $35 cap, the yearly out-of-pocket threshold, and full Extra Help copays. Uncovered drugs are
priced in full and don't count toward the cap. Unit tested. Prices: plan-specific price for the year, else that
plan's prior-year price, else the Oregon median, always labeled.

### 6. Voice: GPT-Live with client delegation; read-aloud: Realtime mini as verbatim TTS
GPT-Live handles turn-taking, interruptions, and speech. It delegates every substantive request; the browser runs
the same `/api/chat` agent and returns the answer with `session.instructions.append` ("Read the following
exactly"). Typed answers are read with `gpt-realtime-2.1-mini` out-of-band responses relayed by the Worker
(the speech endpoint doesn't support that model; older TTS models retire in January 2027). Spoken text is
derived from the written Markdown by `toSpeech()`; numbers in the returned transcript are compared with the
written answer and a notice appears if they differ.

### 7. Answers have a short spoken main part and an optional "More detail" section
Progressive disclosure for older adults and for voice: only the part before `<details>` is spoken.

### 8. Profile = compact facts, proposed by Carol, applied and undoable in the browser
Carol calls `note_profile_facts`; the browser applies updates, shows "I noted: … Undo", and stores the profile
encrypted. Missing facts are simply absent — never treated as "no".

### 9. Python (uv) for the data pipeline
CMS files are large, nested zips (the pharmacy network alone is ~23 GB of text). Python streams them and builds a
SQLite file, then exports SQL for `wrangler d1 execute`. One dependency (pypdf).

### 10. Preact + hand-written accessible CSS
Small bundle (~25 kB gzip), fast on old phones. Native `<dialog>` for sheets, 48 px targets, five text sizes,
dark mode, reduced motion, print styles for summaries. Markdown is rendered to elements, never `innerHTML`.

### 11. Medicare Plan Finder links instead of enrollment
MediCarol never enrolls, never recommends a specific plan, and points to Plan Finder, 1-800-MEDICARE, the
plan, or SHIBA to act.

### 12. Quick replies are typed: answers, inputs, and choices (2026-12-01)
A tapped reply is sent as if the person said it, so replies must be the person's answers to Carol's question and
never talk about answering ("I'll share my ZIP"). `suggest_replies` returns typed replies: `send` (complete answers
like "Original Medicare" or "I'm not sure"), input kinds (`zip`, `text`, `number`, `money`, `list`) that open a
small field with a way back, and `multi` (checkboxes). The rules live in `counseling/quick-replies.md`. If Carol
forgets to offer replies, a small follow-up call proposes them from the answer.

### 13. No avatar: chat with spoken-word highlighting (2026-12-01)
An animated 3D head (three.js, lip sync with Lipsank, expressions from an emotion model) was built and tried in the
preview. In human review the lip sync looked unnatural and the floating head felt unsettling, and a realistic face
risks people believing Carol is a person. It was removed, along with the emotion model (one fewer data processor).
Kept from the experiment: answers are read aloud by default, and the paragraph and word being spoken are
highlighted in the chat, which keeps the whole conversation easy to scroll back through.

### 14. Read-aloud on by default; transcript offered before clearing (2026-12-01)
Spoken answers are on by default, read with `gpt-realtime-2.1-mini` (`gpt-live-1.1` is only for "Talk with Carol"). "Start a new conversation" and "Forget everything"
first offer to download or print the full transcript, which is also available from the menu.

### 15. Name: "MediCarol: Your Medicare Guide" (2026-12-01)
"MedicareGuide" is an existing commercial business, so the product was renamed. Infrastructure names (repository,
Worker, D1 database, preview URL) keep `medicareguide` to avoid churn.

### 16. Welcome screen with a talk-or-type choice and a sound check (2026-12-01)
Each visit starts with a plain-language welcome: free, an AI (not a person or government office), SHIBA for a real
person, don't share ID numbers. People choose "Talk out loud" or "Type"; the tap also unlocks audio so Carol's
voice can play. "Talk" goes through a sound check first: a locally generated test chime (no network) with
"Did you hear it?" and fixes for common problems (volume, iPhone silent mode, Bluetooth, muted tab), and a
microphone test with a live level meter that explains blocked permissions per platform, missing or busy
microphones, and silence. A "Details for someone helping you" box lists browser, audio state, permission state and
the exact error, so a helper on the phone can diagnose problems. The check is also in the menu and is offered
whenever the microphone or Carol's voice fails. Nothing is recorded; the microphone test only measures loudness.
On iPhone, `navigator.audioSession.type = "playback"` lets Carol be heard even in silent mode.

### 17. Medicare Advantage fast path (2026-12-01)
Choosing a Medicare Advantage plan is counselors' most common task, so it is the first starter. The procedure asks
one thing per turn with typed quick replies (ZIP, current coverage, doctors, medicines, what matters most), then
shows three fitting plans with premium, maximum out-of-pocket, stars and estimated drug cost, and the deadline
that applies today.

### 18. Menu navigation is a stack (2026-12-01)
Sheets opened from another sheet stack on top of it with "← Back"; full pages (summary, transcript) opened from a
sheet return to it. Close closes everything; Escape or tapping outside goes back one step. Focus returns to the
control that opened each screen.

### 19. Voice sessions end themselves (2026-12-01)
GPT-Live bills every connected second. Tested: the server closes a session after `idle_timeout_s` (60 s) without
speech. The browser chimes and warns at 40 s, explains the hang-up afterwards, ends a session after 20 minutes or
as soon as the page is hidden (phone locked, another app or tab; no background use; changed 2026-12-01), and reports usage every minute. Client-side voice activity detection (e.g. Silero)
was considered and rejected for GPT-Live: billing is per connected second, so gating audio saves nothing. It would
fit a different, cheaper voice mode (local VAD → transcription → text answer → read-aloud) if voice costs grow.

### 20. Compaction of long conversations (2026-12-01)
Once 24 messages have not been summarized, the oldest are folded into a running summary (worker/agent/compact.ts)
and the last ~12 stay word for word. The summary runs alongside the answer (no extra wait; dropped if it takes more
than 5 s after the answer, retried next turn), is kept in session storage with the conversation, and avoids
identifiers. Model: `COMPACT_MODEL` = gpt-6-luna. In a 13-turn test, Luna's summary was as complete as Sol's
($0.0004 vs $0.0059), and Carol's recall from summary + recent messages matched recall from the full history
(medicines incl. a corrected dose, doctor, every plan's out-of-pocket limit). The quick-reply fallback stays on Sol:
Luna's replies were comparable and 19× cheaper, but its latency was erratic (1.6–31 s) for something people wait on.

### 21. Carol's instructions are sent as developer messages, not `instructions` (2026-12-01)
Measured: gpt-6.2-sol never caches the Responses API `instructions` field (0 of 9,007 tokens, also with filler
text), while the same text as the first developer message caches 8,996 of 9,007 (gpt-6-luna caches both). With
tools, only the ~2,000 tokens of tool definitions were being cached, on every round of every answer. Now the fixed
instructions come first, then the day's context, then summary, history, profile, question. A four-round answer went
from ~2k to 44,588 of 44,849 input tokens cached (about $0.077 → $0.011 at list prices, assuming the cached rate
is a tenth of the normal input rate). Re-check if the model changes.

### 22. Responses to the external evaluation of 1 December 2026 (2026-12-01)
Acted on: reliable "Forget everything" (records erased and verified first, connections close on version change,
other tabs told to drop their copy and reload, failure reported); the test-version warning shows until the server
confirms production (also when the config request fails) and says test submissions may be shared with OpenAI;
Share and Copy are separate and cancelling a share copies nothing; large-text layout on small screens (chips wrap,
avatar hidden, header scrolls away, slimmer composer); logs carry only error kind, HTTP status and provider error
code; Content-Security-Policy, frame denial and Permissions-Policy on all static assets (`public/_headers`,
checked with chat, transcript download, sound check and voice: no violations); a note that downloaded, printed,
shared or copied copies survive "Start over for someone else". Deferred, in LAUNCH_CHECKLIST: atomic budget
reservations and a non-IP allowance for shared networks; asking "remember me on this device?" when the first
personal detail is saved; testing a visible "Send" label and mode-first composer with first-time users.

### 23. Answers are slides: spoken steps with cards (2026-12-01)
Testing showed voice mode was confusing: Sol's written answer appeared in the chat while GPT-Live spoke a shorter
version, so people saw two different answers. Now every answer is a short series of steps (shared/slides.ts): each
paragraph is one spoken step, and a card written right after it (`:::compare|list|steps|fact|contact|note Title`
… `:::`) is shown while that step is spoken. Cards are shown, not read, so the paragraph must carry the point.
Plain lists and tables outside cards still become cards and are still read aloud (older answers keep working).
- **Voice mode** hides the chat and composer and shows one surface (web/stage.tsx): the current step's card and
  words, following GPT-Live's speech (progress from its output transcript), with Previous/Next, More detail,
  sources, and the full conversation one tap away. GPT-Live speaks exactly the steps' text. Its greeting now names
  what Carol can help with, and the screen shows the same topics.
- **Typed mode** shows the same steps and cards stacked, at the reader's pace; read-aloud highlights the step and
  word being spoken. Comparison cards become one labeled block per row on small screens.
- One parser drives the written answer, read-aloud, highlighting, GPT-Live's script and the stage, so what is
  spoken and what is shown can't drift apart. Evaluations should be re-run with the new format.

### 24. License: GNU AGPL-3.0-or-later (2026-12-01)
Changed from Apache-2.0 so that anyone who runs a modified MediCarol as a service must offer its source to their
users. The app links to its source from "Privacy and about MediCarol". All dependencies' licenses are compatible.

### 25. Voice timing, quieter typing, compact header, accessibility fixes (2026-12-01)
- **Words appear as Carol says them.** GPT-Live's transcript arrives ahead of its audio, so the voice stage measures
  her actual audio level and reveals each word (and moves to the next slide) by audible speaking time at a learned
  rate (voiced syllables per second, starting at 6.3 as measured). Citation numbers appear when a step is finished.
- **No background voice use:** the session ends as soon as the page is hidden.
- **Header:** one row ("MediCarol" + Menu; the tagline is still read by screen readers on narrow screens). The
  language switch moved to the menu (it remains on the welcome page). The test-version banner was removed from the
  chat; the warning stays on the welcome page and in the privacy page.
- **External evaluation v2:** End stays reachable at large text (controls wrap, End first); "Read this card" reads a
  shown-only card on request, tables row by row with column names (and Carol will read a card when asked by voice);
  Previous/Next hold the chosen slide until "Follow Carol" and announce the slide; citations move focus to the cited
  source with "Back to the answer"; localized source/table labels; card heading levels fit their page; the skip link
  targets the voice stage in voice mode; the transcript reflows; choosing Type turns off automatic read-aloud unless
  the person has chosen it in the menu. Not done: a "use this device once" choice before the first question.

### 26. What Carol says is the text; voice mode is the conversation (2026-12-01)
Early user testing: cards were distracting, and moving between slides (with the previous text disappearing) was
confusing and poor for accessibility. People want to follow the words as Carol says them.
- **Answers:** the text is what Carol says. Lists she reads stay inline. A table she shows but doesn't say is one
  optional, collapsed "details" section under its step (Carol's rules: at most one, only for real comparisons).
  Cards for facts, contacts, steps and warnings are gone: those are said. Replaces the card styling of #23.
- **Voice mode:** the conversation stays on screen; a voice bar (status, what Carol is hearing, End, Mute) replaces
  the typing box. Carol's greeting and short replies appear as her own bubbles as she says them; the answer she
  reads appears step by step, word by word, in step with her voice (#25), and earlier steps stay. Slides,
  Previous/Next and "Follow Carol" are gone (replaces #23's voice stage and part of #25).
- **Read aloud** is offered only on the latest answer.
- **Unanswered short replies:** a user's "Sure" (answering Carol's question) got no response. GPT-Live is now told
  to delegate one-word answers to the backend's question and never stay silent; if it still hasn't responded 5 s
  after the person stops, the browser reminds it once. Words Carol already answered aren't carried into the next
  request.
- **Voice:** the owner chose Bubbie (English) and Tinta (Spanish), but they are ChatGPT voices the API refuses
  ("Voice session access denied"). LIVE_VOICE_EN / LIVE_VOICE_ES now take a built-in name or a designed voice id;
  the preview uses two free prompt-designed voices (a warm, clear woman in her mid-fifties; Mexican-American for
  Spanish), with the description repeated in GPT-Live's instructions. Unusable voices fall back to marin. Designed
  voices work only with GPT-Live, so read-aloud in typed mode keeps marin.

### 27. Ready to go live: private key, Turnstile, server-side voice accounting, signed read-aloud (2026-12-01)
Owner decisions: use only the private-data key everywhere and drop the "made-up information only" disclaimers;
implement the worthwhile findings of the internal evaluation (INTERNAL-EVAL-v1, kept out of the public repo).
- **Key:** `OPENAI_PRIVATE_DATA_API_KEY` for preview, local, evaluations. The designed voices were recreated in its
  project (same descriptions; voices are project-scoped).
- **Read-aloud signatures (S3):** the open-source client made `/api/speech` usable as a free TTS service. Now
  `/api/chat` signs each spoken unit (HMAC, valid for a day) and `/api/speech` speaks only signed text.
- **Voice accounting (S1):** a Durable Object per session attaches to OpenAI's sideband connection, charges the
  billed seconds OpenAI reports (verified: 72 s and 93 s sessions charged exactly), closes at 20 minutes or when the
  budget runs out, and falls back to wall-clock charging. At most two open sessions per visit. The browser's
  report is diagnostics only.
- **Turnstile (S2):** invisible check per visit; budgets per visit instead of per IP; visits capped per network per
  day. Automation (smoke tests, evals) can't pass Turnstile and uses a secret service token.
- **Voice:** "Stop talking" (silences Carol locally until the person speaks; GPT-Live has no cancel event), specific
  messages for budget and busy, error counts in diagnostics, AudioContext resumed on route changes, 12 s timeout on
  session creation. The first answer step can be sent to GPT-Live while Sol writes the rest (multiple appends per
  delegation are allowed); in tests Sol's text arrived within ~1.5 s after its lookups, so the gain is small.
  The "unanswered reply" reminder now sends `delegation_id: null` as the API requires.
- **Accessibility:** larger citation touch targets, `aria-busy` while an answer is revealed, still status dot under
  reduced motion, typing area in a landmark. axe (WCAG 2.2 AA + best practices) is clean in light and dark mode,
  typed and voice.
- **Quality and reliability:** shorter-step rules (≤ ~40 words, no semicolon lists) with mechanical checks in the
  evaluation report; a voice-mode one-word-reply case; `npm run smoke` browser tests; a test that the cached
  prompt stays first.
- Not done: one voice for both modes (designed voices only work in GPT-Live; read-aloud keeps marin); Luna for
  quick replies (not re-tested).

### 28. "Must cover" list and a completeness check, not a different voice pipeline (2026-12-01)
The evaluation's misses were omissions in Sol's written answers (the evaluations never involve GPT-Live), so the
fix is on the writing side:
- **Must-cover list** (`counseling/must-cover.md`): 30 items by topic, each an exact statement of one rule with
  "When" it applies, English and Spanish text, and knowledge-base sources; amounts are fact placeholders so they
  update with data releases. Every item was checked against Medicare.gov, Medicare & You, SHIBA's 2027 Oregon
  guide, or the Oregon Division of Financial Regulation. Carol's instructions include the list.
- **Completeness check** (`src/worker/agent/check.ts`): Luna lists the items that apply and quotes where Carol
  already made each point; only unquoted items are added, word for word with citations, to "More detail". Asking
  for the quote fixed its first version, which re-added points Carol had made in other words. It runs after the
  new `answered` event, so voice never waits for it.
- **Evaluations:** grader told not to expect facts only it was given; three unfair expectations rewritten;
  partial passes, check additions and adviser review status in the report; `--repeat` shows unsteady results.
- **Correction to #27-era work:** the evaluation flagged Carol's Oregon birthday-rule window ("30 days before to
  30 days after") as wrong, and commit 37566c9 "fixed" it to "birthday plus 30 days". That was backwards: OAR
  836-052-0143 has read "beginning 30 days prior to a person's birthday and for 30 days after" since 2023-01-01
  (Secretary of State text; DFR fact sheet, March 2023; SHIBA guides 2026–2027). The knowledge base held an
  outdated third-party copy of the rule (oregon.public.law), which misled both the case author and the fix. It
  was replaced by the DFR fact sheet, the case and Carol's instructions were corrected, and the evaluation README
  now asks advisers to confirm expectations, not only answers.


### 29. Topic briefs, fuller data and a fairer evaluation, not a bigger model (2026-12-01)

After the must-cover list, the evaluation scored 83%: no MUST failures, but partial credit on fine details (QMB
paying the Part A premium, signing up for Part A only while working, the 20% for outpatient therapy, Extra Help
copays). About half of the partials were the measurement's fault and half were real gaps. A larger model or more
reasoning would cost several times as much and wouldn't fix either: the misses were details Carol never saw in her
search results, or figures missing from the data.

- **Measurement:** expectations were split into single checkable points, with background moved to `note:` lines;
  each transcript is graded twice and disagreements are reported as "split"; the grader now sees Carol's tool
  results (through a service-only trace) and knows the source list is added by the app.
- **Topic briefs:** eight sourced reference sheets that Carol loads with `get_topic_brief` when a question touches
  their topic, so she starts from a counselor's full picture rather than search fragments. Every fact names its
  sources and every amount comes from the facts table.
- **Data gaps:** 2027 Extra Help copays and the SHIBA phone number were added as facts; the facts build now warns
  when a key has a value for the previous year but not the newest. The must-cover item on applying for Medicare
  Savings Programs now names ODHS Aging and People with Disabilities (800-282-8096), as SHIBA's 2027 guide does.

### 30. Plan counts, Extra Help premiums and counseling about coverage choices (2026-12-01)

The starting preview evaluation passed 184 of 206 MUST checks across two runs. Both working-past-65
conversations left the Part A-only application route unclear. The Medicare enrollment page and the HSA
section of *Medicare & You* support two distinct choices. Carol now explains how to request premium-free
Part A alone through Social Security and how the actual coverage start affects employee and employer
HSA contributions. The enrollment brief distinguishes the start dates for premium-free Part A and Part B.

- Plan search counts all matches before limiting rows and can search only the requested special-needs types.
  The previous inclusive search could bury a special-needs plan below the row limit. The regular mixed search
  remains available when someone wants to compare both kinds of plans.
- A targeted transcript exposed two different premiums for one plan with full Extra Help. Plan search and
  drug-cost estimates now use the CMS low-income Part D premium plus the applicable Part C premium.
  Missing premium components or missing prescription prices leave the total unknown. If the estimate uses a formulary generic, the tool identifies that substitution for Carol to confirm.
- Cost comparisons distinguish fixed amounts from estimates and explain how to obtain a missing approved
  amount. Coverage comparisons address Medigap health questions, drug coverage and how to confirm a network.
  A second targeted run confirmed the D-SNP count but omitted how OHP works with Medicare. The checker now has a sourced explanation of payment order, remaining costs and additional services. Screening compares the person's income with the published limit. Spanish referrals offer named resources,
  and the optional photo path explains how to cover identifying details.
- The completeness check looks for the actionable point, including conditions that affect the person's decision.
  It can append only the existing sourced English or Spanish text to the unspoken detail section.
- The service-only trace and grader now retain larger excerpts for plan and drug lookups. The cases,
  expectations, models and two-grade scoring method are the same as in the baseline. An adviser should check
  SHIBA's interpreter availability. The knowledge build supports its Spanish brochure and separately documents
  interpreter access through Social Security and Medicare.

Two complete preview evaluations used the same 13 cases, two conversations per case and two grades per
conversation. The first passed 194/206 MUST checks outright (94.17%, or 95.15% counting splits as half).
After clarifying QMB bills, prescription quantity limits and how to respond when asked to choose a plan,
the final run (`20261201-210827`) passed 195/206 outright (94.66%). Six were partial and five split, for
95.87% with half credit for splits. SHOULD passes rose from 25/32 at baseline to 29/32. Median turn time
rose from 10.4 to 12.0 seconds. Adviser review priorities are the Spanish screening and enrollment answers,
rural network verification and spoken steps that pack several ideas into one sentence.

### 31. Counselor mode, emailed transcripts, plan directory network checks, a fresh public repository (2026-12-02)

- **Counselor mode.** The welcome page now asks who the help is for: "Myself" or "A client I counsel" (switchable in
  the menu, which starts a new conversation). Counselors get the same Carol, rules and tools, with
  `counseling/counselor-mode.md` added to the static prompt: a colleague's tone, the client in the third person,
  next steps, documents and deadlines, and "For your client:" wording for anything to pass on. Client facts are
  memory-only (like shared-computer mode) and "New client" clears them; Carol never asks for client identifiers.
  Rejected: a separate counselor prompt or agent (two prompts drift apart, and the evaluations cover one).
- **Email the conversation.** Offered in the menu, the transcript view, before clearing, and as a quick reply when
  someone seems finished. The Worker sends it over SMTP from an ordinary mailbox (initially
  `thecoeurnix@gmail.com`, set by `EMAIL_FROM`; the password is the `SMTP_PASSWORD` secret), so no email service
  sees the content beyond the mailbox provider. To keep the address from being used for spam or phishing, only
  signed exchanges can be sent: `/api/chat` signs the question as sent, the whole answer and its sources (HMAC, 7
  days). Unsigned spoken small talk is left out and the sheet says so. Limits: 3 a minute and 5 a day per visit,
  300 a day in total; counted before sending. Address and content are never logged. Residual risk: the person's
  own typed questions are included, so someone could put a short message in a question and mail it, with Carol's
  answer, to a stranger, at most 5 a day per visit behind Turnstile. Accepted for now; watch the `email` log counts.
  Rejected: a transactional email service (another processor of health-related text) and `mailto:` links
  (lose formatting and links, long-URL limits).
- **Provider networks from the plans' own directories.** CMS-9115-F requires Medicare Advantage organizations to
  publish a public FHIR Provider Directory API. `check_provider_network` matches a clinician's NPI to the networks
  of specific plans (shared network references between the clinician's PractitionerRoles and the plan's
  InsurancePlan). Tested against live directories on 2026-12-02: UnitedHealthcare, Humana and Devoted work (44 of
  about 95 Oregon 2027 MA plans). Not usable yet: Centene/Wellcare (no searchable MA plan ids), PacificSource
  (timeouts), Regence/Cambia (needs a token), Kaiser, ATRIO, Aetna, SCAN, CareOregon and the smaller plans (no
  public endpoint found). Only the public NPI and plan id are sent. Carol says what the directory lists, never
  "is in network", and always says to confirm with the plan and the office. The rural guidance (procedure,
  must-cover `pr-rural`) asks people to check every provider including the specialists and hospital they travel
  to, and what happens if no network provider offers a covered treatment.
- **Adviser priorities from #30.** Spoken steps: one idea per step; a fourth sentence means two steps. Spanish
  screening: state the rules for all Medicare Savings Programs (no savings test, automatic Extra Help), explain
  coseguro in plain words, and where to find income before deductions. Spanish enrollment: the general 7-month
  rule with the person's months, ending a Marketplace plan is the person's step, and Spanish help when calling
  SHIBA (asked for, not promised). Rural: if no Advantage plan is available, lead with whom to call now.
- **Welcome art** gently animates (sun rise and glow, birds, drifting cloud, swaying firs, river glints) with CSS
  inside the SVG; motion stops for `prefers-reduced-motion`, and a renderer that doesn't animate shows the full scene.
- **Repository.** The project moves to a new public repository, `coeurnix/medicarol`, starting from a single
  commit of the current tree; the old `coeurnix/medicareguide` becomes private and keeps the earlier history.
  Commits no longer carry AI co-author trailers: authorship is the maintainers' responsibility (OpenAI and
  Anthropic models both helped build MediCarol). Cloudflare resource names keep `medicareguide` (#15).

Preview evaluation `20261202-081806` (14 cases including the new counselor case, two conversations each, two
grades each): 206/218 MUST checks passed outright (94.50%), 8 partial and 4 split, 95.41% with half credit for
splits; no failures. Mechanical format warnings fell from 40 to 31 despite the extra case. Spanish screening
passed 10/10 and 9/10 (one split); the counselor case 6/6 and 5/6 (one split). The rewritten network text had
dropped "look the doctor up in the plan's provider directory" and rural Harney lost that point in both runs; it was
restored, and a re-run (`20261202-085359`) passed 15/16. Still open for the adviser: the Spanish enrollment answers
give the person's months without the general 7-month rule and don't offer SHIBA, and voice steps sometimes join two
benefits in one sentence.

### 32. Names are welcome; transcript email through Cloudflare, not a mailbox (2026-12-02)

- **Names.** The owner judged that being able to give Carol a name makes MediCarol friendlier and easier to use, and
  that the warning against sharing a name did more harm than good. The welcome page, privacy notice and counselor
  greeting no longer ask people to withhold their name. Carol may ask once, optionally and after helping, what the
  person likes to be called, uses it now and then, and saves it as `name` in the on-device profile; a returning
  person is greeted by it. Counselors may use a client's first name (memory only). The privacy notice says the name is
  saved on the device and sent with questions like the rest of the conversation (OpenAI receives it with each request,
  as it does everything else the person types). Medicare and Social Security numbers and street addresses are still
  declined and still rejected by the profile tool.
- **Email through Cloudflare.** Sending from the owner's Gmail account would have kept every transcript in that
  account's Sent folder, which the owner does not want: MediCarol should send the email and keep no record of it.
  Email now goes through Cloudflare Email Service (`send_email` binding, Workers Paid) from
  `carol@medicarol.coeurnix.party`, with replies to `thecoeurnix@gmail.com`. A subdomain keeps MediCarol's sending
  reputation and settings separate from other projects on `coeurnix.party`. The SMTP client was removed. Cloudflare
  still keeps delivery records, and message bodies for about seven days unless "Email preview" is turned off for the
  domain, which is a launch requirement. Replies to the reply-to address can quote the transcript; the footer warns
  that replies go to the people who run MediCarol.

### 33. Voice stays GPT-Live + Sol; a Gemini Live pathway is built, evaluated and kept switched off (2026-12-02)

- **Why we tried it.** Gemini 4 Live (released 2026-12-02) is a fast speech-to-speech model that can call tools, so
  Carol could talk directly, without a second model writing each answer, and answer in about a second and a half
  instead of six.
- **What was built** (ARCHITECTURE.md, "Voice conversations: two backends"): `VOICE_BACKEND` = `openai` | `gemini`.
  The Gemini pathway relays audio through the Worker (the key never reaches the browser), uses Carol's instructions
  and tools (`counseling/voice-direct.md` replaces the written-answer format), keeps the completeness check, email
  signing and budgets, and compacts long calls with Luna summaries and fresh sessions because Gemini Live has no
  prompt caching. Optional Grounding with Google Search for things MediCarol's sources can't cover. Voices chosen to
  resemble Carol's: `en-us-podcaster-11` and `es-419-tutor-3`. Evaluations can now run either pathway, with the
  person's lines spoken by a synthetic voice (`--backend gemini --input audio`) and a cost estimate per conversation
  (`evals/costs.py`, `evals/compare.py`).
- **Result** (`evals/comparisons/2026-12-02-voice-openai-vs-gemini.md`): GPT-Live + Sol met 93% of required points
  at about $0.16 per conversation; Gemini, after fixing its first-version problems (answering before its lookups
  returned, too few lookups, reading source codes aloud), met 65–73% at $0.11–0.14, with Carol starting to speak
  after about 1.6 s instead of 5.7 s. Its misses are missing detail: a spoken answer leaves out what Sol puts on
  screen. Thinking mode cost three times as much for little gain. Speech recognition was good.
- **Decision (owner).** Keep the OpenAI pathway. The Gemini pathway stays in the code, off in both environments
  (`VOICE_BACKEND=openai`, `VOICE_BACKEND_SWITCH=false`, `GEMINI_SEARCH=off`), and the Gemini key was removed from
  the preview Worker. Revisit when Google improves the model; a written companion for the screen and a shorter fixed
  prompt are the next things to try. Before any real person uses it, complete the Gemini items in the launch checklist.
- **Also decided today:** no service-wide daily caps (the provider projects' spending limits are the hard stop);
  per-visit caps on production of 2,000,000 token units and 90 voice minutes. Until production is deployed, its
  settings and database migrations mirror preview's (migration 0005, web-search counters, is applied to both).
