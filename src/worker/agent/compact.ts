// Conversation compaction. Long conversations would otherwise send every earlier message on every turn. Instead,
// the oldest messages are folded into a running summary, and the most recent messages are kept word for word.
//
// The browser keeps the summary with the conversation (session storage, cleared with it) and sends it back with
// later questions. It replaces only what is *sent*: the full conversation stays on the person's screen and in
// the transcript. The summary avoids identifiers (names, Medicare or Social Security numbers, addresses), so
// compaction also reduces how much personal detail is resent.

import type { ChatRequest, ChatTurn } from '../../shared/types';
import { CITATION } from '../../shared/speech';

export const KEEP_RECENT = 12;   // messages kept word for word (about six exchanges)
export const COMPACT_AT = 24;    // fold older messages in once the unsummarized history reaches this
export const MAX_SUMMARY_CHARS = 6000;

/** How many of the oldest history messages to fold into the summary now (0 = not yet). */
export function compactionSize(history: ChatTurn[]): number {
  if (history.length < COMPACT_AT) return 0;
  let n = history.length - KEEP_RECENT;
  while (n > 0 && history[n]?.role !== 'user') n--;   // the kept part starts with the person's message
  return n;
}

const INSTRUCTIONS = `You keep the running summary of a conversation between a person and Carol, an AI Medicare counselor in MediCarol (Oregon). Carol will read your summary instead of the older messages, followed by the most recent messages word for word. Update the summary so it also covers the older messages given to you.

Keep everything Carol needs to continue helpfully:
- What the person wants help with, and questions still open.
- Facts about their situation they shared: current coverage and plan names, medicines (with doses), doctors and pharmacies, county or ZIP code, income or help programs, deadlines, letters they received.
- What Carol explained, compared or recommended, with the key figures (premiums, deductibles, maximum out-of-pocket, drug costs, star ratings, dates, plan year).
- Decisions, preferences, options the person rejected, and corrections (use the corrected information and say it was corrected).
- Next steps, and anything Carol offered or promised to do.

Rules:
- Write short bullet points under a few headings, in English, at most 350 words. Leave out greetings and small talk.
- Never include names, Medicare or Social Security numbers, street addresses, phone numbers, email addresses, or other identifiers. Say "the person".
- Only record what was said. Do not add facts, advice or opinions.`;

export function compactRequest(summary: string | undefined, turns: ChatTurn[], model: string, client: string): Record<string, unknown> {
  const transcript = turns
    .map((t) => `${t.role === 'user' ? 'Person' : 'Carol'}: ${t.text.replace(CITATION, '').slice(0, 4000)}`)
    .join('\n\n');
  return {
    model,
    instructions: INSTRUCTIONS,
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text:
      `Current summary:\n${summary?.trim() || '(none yet)'}\n\nOlder messages to fold into the summary:\n\n${transcript}\n\nWrite the updated summary.` }] }],
    reasoning: { effort: 'low' },
    max_output_tokens: 2000,
    prompt_cache_key: 'carol-compact-v1',
    safety_identifier: client,
  };
}

/** Developer message placed before the recent history when a summary exists. */
export function summaryMessage(summary: string): string {
  return `Summary of the earlier part of this conversation (the older messages themselves are not shown):\n\n${summary}`;
}

export type CompactionInput = Pick<ChatRequest, 'history' | 'summary'>;
