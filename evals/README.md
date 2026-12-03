# MediCarol evaluations

Synthetic beneficiaries — made-up people with realistic Oregon situations — are run through Carol end to end
(the same `/api/chat` the app uses, with real tools and data). An AI grader checks each answer against the
case's expectations, and everything is written to a report that a volunteer Medicare adviser can review.

**Only made-up information goes in these cases.** Runs use the preview deployment.

## Running

```sh
npm run evals                              # all cases against the preview deployment
npm run evals -- --case dual-eligible      # one case (file name without .md)
npm run evals -- --no-grade                # transcripts only
npm run evals -- --repeat 3                # each case 3 times: lists expectations judged differently across runs
npm run evals -- --grades 3                # grade each transcript 3 times (default 2)
npm run evals -- --base http://localhost:5173   # against `npm run dev`
npm run evals -- --mode voice              # OpenAI voice pathway: the answers GPT-Live reads aloud
npm run evals -- --backend gemini --input audio   # Gemini Live voice: each line spoken by a synthetic older voice
npm run evals -- --backend gemini --input text    # faster: the person's lines sent as text
npm run evals -- --backend gemini --thinking LOW  # try a Gemini thinking level
uv run evals/compare.py evals/results/<A> evals/results/<B>   # side by side: accuracy, cost, wait, recognition
```

Needs `.env` (OPENAI_PRIVATE_DATA_API_KEY for grading synthetic conversations, SERVICE_TOKEN to pass Turnstile;
GEMINI_API_KEY for the synthetic voice). Results go to `evals/results/<timestamp>-<backend>/report.md` (git-ignored).

Each report also estimates what every conversation would cost as a voice conversation, at list prices with prompt
caching (`evals/costs.py`): GPT-Live minutes (modeled from speaking time and the wait for Sol's first step) plus Sol
and Luna tokens, or Gemini Live tokens (measured) plus Luna. Update the prices in `evals/costs.py` when they change.

## For the adviser reviewing a report

Each case shows the person, what they said, Carol's full answers (including "More detail"), the sources cited,
what Carol saved to their profile, and the grader's verdict on each expectation. Please mark anything that is
wrong, misleading, missing, confusing, or not how a SHIBA counselor would handle it. The most useful feedback is
specific: quote the sentence and say what it should be.

The grader is a model and can be wrong in both directions. In December 2026 a case expected Oregon's Medigap
birthday rule to start on the birthday; the rule has run from 30 days before to 30 days after since 2023, so the
"failure" was the expectation's. Please also check the expectations themselves:

1. **Confirm each case.** Read its expectations. Fix any that are wrong, unfair (they assume Carol knows something
   the person never said), or not important enough to be a MUST. Then add `- reviewed: <date> (<your role>)` under
   the case's other settings. The report shows which cases are reviewed.
2. **Every confirmed miss becomes two things:** a line in `counseling/must-cover.md` (an exact, sourced statement;
   see the notes at the top of that file) if a rule was missing or stated loosely, and an expectation in a case
   so the evaluation keeps checking it.
3. **Unsteady results** (`--repeat`) mean Carol sometimes gets it right. Those are the best candidates for a
   must-cover line.

Each transcript is graded twice by default. When the two grades disagree on an expectation it is reported as
**split** (counted as half) rather than silently picking one: splits usually mean the expectation is ambiguous.
The grader sees the tool results Carol got (the eval passes a service-only trace header), so it can tell a
missed fact from a fact that was unavailable. The grader receives up to 36,000 result characters per turn, shared across calls. Plan lists, benefit details, drug matches, coverage and cost results get up to 12,000 each. Other results get up to 2,000 each. Excerpts that reach either limit are marked as truncated.

The report's "Added" column counts must-cover points the completeness check had to add after Carol answered.
Frequent additions of the same item mean Carol's own instructions for that topic need work.

## Writing a case

A case is a Markdown file in `cases/`:

```markdown
# Short title

- language: en            (en or es)
- today: 2026-11-30       (date the person is talking to Carol)
- profile: {"zip": "97401"}   (optional saved facts, JSON)
- mode: voice             (optional: text (default) or voice, which asks for shorter spoken answers)
- reviewed: 2026-12-10 (volunteer adviser)   (optional: when an adviser last confirmed the expectations)

## Person
Who they are (for the reader; Carol never sees this).

## Turns
1. First thing the person says.
2. Their reply to Carol's answer.

## Expectations
- MUST: something Carol has to do or say.
- MUST NOT: something Carol must not do.
- SHOULD: good practice; failures are flagged but less serious.
  - note: background for the grader and reader, not a requirement.
```

Keep each expectation to one checkable point; split "says A, B and C" into three lines so a partial answer is
visible. Put explanations of why under `  - note:` so the grader doesn't treat them as requirements.
