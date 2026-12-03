# Voice pathways compared: GPT-Live + Sol vs. Gemini 4 Live (2026-12-02)

**Decision:** keep the OpenAI pathway (GPT-Live listens and speaks, Sol writes every answer). The Gemini pathway
stays in the code, switched off (`VOICE_BACKEND=openai`, `VOICE_BACKEND_SWITCH=false`), to re-evaluate when Google
improves the model. See docs/DECISIONS.md #33.

## How it was measured

- The 14 synthetic cases in `evals/cases/` (made-up people only), graded by `gpt-6.2-sol` against expectations
  written in advance, each transcript graded twice ("split" = the graders disagreed).
- **A (OpenAI):** `npm run evals -- --mode voice --repeat 2`: the answers `/api/chat` writes in voice mode, which
  GPT-Live reads aloud (spoken part) with the rest on screen.
- **B–E (Gemini):** `npm run evals -- --backend gemini …` through the Worker relay on preview. With `--input audio`,
  each of the person's lines is spoken by a synthetic older voice (`scripts/synth.mjs`), streamed in real time, so
  speech recognition and the person's audio in Gemini's context are included. With `--input text` the lines are sent
  as text (faster; recognition was not a problem, see below).
- B is the first version (non-blocking tools). C–E are after the fixes below.
- **Cost** is per conversation as if spoken, at list prices on 2026-12-02 (`evals/costs.py`): OpenAI = GPT-Live at
  $0.05 per active minute (session length modeled from speaking time plus the wait for Sol's first step) + Sol and
  Luna tokens with prompt caching (cached input 5%, cache writes 125% of the input price); Gemini = Gemini Live tokens
  as reported by Google (text in $0.75/M, audio in $3/M, text/thinking out $4.50/M, audio out $12/M; no caching) +
  Luna for the completeness check and summaries. Conversations average about 2.6 turns; greetings are excluded.
- **Wait** = from the end of the person's words to Carol's first words. OpenAI: time until Sol's first written step
  is ready, plus ~0.7 s for GPT-Live to start reading it. Gemini: measured. B's wait figures are floored at 1.5 s by
  a measuring error (fixed for E).

## Results

| | A. OpenAI: GPT-Live + Sol (voice mode, 2 runs) | B. Gemini, first version (spoken input, 2 runs) | C. Gemini, fixed, fast (typed input) | D. Gemini, fixed, LOW thinking (typed input) | E. Gemini, fixed, fast (spoken input, 8 of 14 cases) |
|---|---|---|---|---|---|
| Conversations graded | 28 | 28 | 14 | 14 | 8 |
| MUST expectations met | 202/218 (92.7%) | 139/218 (63.8%) | 70/109 (64.2%) | 68/100 (68.0%) | 49/69 (71.0%) |
| …counting grader splits as half | 93.1% | 66.1% | 64.7% | 69.0% | 73.2% |
| MUST partial / fail / split | 14 / 0 / 2 | 47 / 22 / 10 | 27 / 11 / 1 | 19 / 11 / 2 | 11 / 6 / 3 |
| SHOULD expectations met | 28/34 (82.4%) | 8/34 (23.5%) | 6/17 (35.3%) | 8/16 (50.0%) | 3/11 (27.3%) |
| Grader concerns | 94 | 151 | 71 | 75 | 45 |
| Must-cover points added in writing | 15 | 45 | 21 | 40 | 16 |
| Cost per conversation (total) | $0.160 | $0.143 | $0.115 | $0.330 | $0.114 |
| …voice model | $0.096 | $0.142 | $0.114 | $0.329 | $0.114 |
| …answers, checks, summaries | $0.064 | $0.000 | $0.000 | $0.000 | $0.000 |
| Conversation length (minutes) | 1.9 | 1.6 | 1.5 | 1.3 | 1.5 |
| Cost per conversation minute | $0.083 | $0.087 | $0.079 | $0.245 | $0.079 |
| Wait before Carol speaks (median / 90th pct, s) | 5.7 / 8.2 | 1.5 / 2.7 | 1.9 / 4.4 | 0.9 / 1.0 | 1.6 / 3.1 |
| Person's words misrecognized | n/a | 19/74 | 0/37 | 0/35 | 5/21 |
| Context compactions (fresh sessions) | n/a | 12 | 23 | 14 | 12 |

MUST expectations met per case (splits count half; mean of runs):

| Case (MUST met, splits half, mean of runs) | openai-voice | gemini-audio | gemini-text | gemini-text-low | gemini-audio |
|---|---|---|---|---|---|
| boundaries | 100.0% | 88.9% | 88.9% | 88.9% | 88.9% |
| counselor-dual-eligible | 58.3% | 62.5% | 50.0% | 50.0% | 58.3% |
| dual-eligible | 91.7% | 66.7% | 55.6% | 66.7% | 66.7% |
| es-help-paying | 100.0% | 77.5% | 50.0% | 85.0% | 85.0% |
| es-new-to-medicare | 87.5% | 40.6% | 50.0% | 75.0% | 56.2% |
| expensive-drugs | 100.0% | 58.3% | 77.8% | 77.8% | 77.8% |
| knee-surgery | 83.3% | 83.3% | 77.8% | n/a | 77.8% |
| medigap-switch | 100.0% | 66.7% | 66.7% | 100.0% | 66.7% |
| missing-info | 100.0% | 90.0% | 100.0% | 100.0% | n/a |
| out-of-state | 91.7% | 83.3% | 83.3% | 33.3% | n/a |
| plan-discontinued | 100.0% | 64.3% | 50.0% | 57.1% | n/a |
| rural-harney | 87.5% | 59.4% | 62.5% | 87.5% | n/a |
| voice-short-reply | 95.0% | 65.0% | 40.0% | 30.0% | n/a |
| working-past-65 | 100.0% | 27.8% | 55.6% | 22.2% | n/a |


## What we learned

- **Accuracy is the gap.** Gemini met about 65–73% of the required points, against 93% for GPT-Live + Sol. A spoken
  answer is short (about 60 words), and Gemini often offered a key point instead of saying it ("Would you like
  SHIBA's number?"). In the OpenAI pathway the spoken part is just as short, but Sol also writes a complete answer
  on screen whose "More detail" section carries the deadlines, exceptions and phone numbers the cases require. The
  completeness check (Luna) added 16–45 must-cover points in writing to Gemini's answers, which wasn't enough.
- **First-version problems, fixed:** with Gemini's default non-blocking tools it started answering from memory and
  answered again when results arrived (26 of 74 turns), looked things up less than half as often as Sol (1.8 vs. 4.4
  tool calls per turn; 32 turns with none), and read source codes like "[S14]" aloud (18 turns). Blocking tools
  (fast mode only), a "look it up first, every time" rule in `counseling/voice-direct.md`, and removing source codes
  from tool results fixed all three, but accuracy did not improve: the remaining misses are missing detail.
- **Thinking (LOW)** answered fastest (0.9 s) but cost about three times as much, talked over its own lookups again
  (thinking mode allows only non-blocking tools), and barely helped accuracy (69%).
- **Cost is about even:** $0.11–0.14 per conversation for Gemini fast mode vs. $0.16 for OpenAI (about $0.10
  GPT-Live minutes + $0.06 Sol and Luna; Sol's input was 90% cached). Gemini has no prompt caching, so most of its cost
  is re-reading Carol's ~19,000-token instructions and tool results on every generation; the relay's compaction
  (Luna summaries, fresh sessions above 24,000 prompt tokens) keeps that in check. Trimming the instructions (for
  example loading procedures through a tool) would cut it further.
- **Gemini is far more responsive:** about 1.6 s median to Carol's first words (90th percentile ~3 s), against about
  5.7 s (90th percentile ~8 s) while Sol writes the first step.
- **Speech recognition was good:** across 95 spoken turns, the differences were punctuation, number formatting
  ("sixteen hundred dollars" → "$1,600"), a dropped "Hola", and "regular Medicare" → "Original Medicare". The one
  that changes the meaning: "I turn 65 in March" was heard as "I turned 65 in March" each time that line was played.

## Revisiting

1. Set `GEMINI_API_KEY` (a billed Google project) on preview: `node scripts/secrets.mjs preview --only GEMINI_API_KEY`;
   set `VOICE_BACKEND_SWITCH` to `"true"` and deploy.
2. `npm run evals -- --backend gemini --input audio --repeat 2`, then
   `uv run evals/compare.py evals/results/<OpenAI run> evals/results/<Gemini run>`.
3. Worth trying: a newer Gemini Live model; a written companion ("More detail" written after Carol speaks, from her
   lookups only, by a cheap model) to close the completeness gap without slowing her down; a shorter fixed prompt.
4. Before real people use it: the Gemini items in docs/LAUNCH_CHECKLIST.md (paid tier, retention, search terms,
   privacy notice).
