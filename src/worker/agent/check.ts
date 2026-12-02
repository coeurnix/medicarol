// Completeness check. After Carol answers, a small, fast model compares the conversation with the "must cover"
// list and picks items that clearly apply but weren't covered. Their pre-written, sourced text is added to the
// answer's "More detail" section, so the check never writes facts of its own. "More detail" isn't spoken, so in a
// voice conversation Carol keeps reading while this runs.

import type { Env } from '../env';
import { errorFacts } from '../log';
import { createResponse } from '../openai';
import type { ToolContext } from '../tools/context';
import type { ChatRequest } from '../../shared/types';
import { addDetails, CITATION } from '../../shared/speech';
import { MUST_COVER, MUST_COVER_IDS, renderItem, type MustCoverItem } from './mustcover';
import { profileMessage } from './prompt';

export const MAX_ADDED = 3;
const TIMEOUT_MS = 8000;
const HISTORY_TURNS = 6;

export const CHECK_RULES = `You check answers from Carol, an AI Medicare counselor for people in Oregon, for important points she left out.
Below is a "must cover" list. Find the items that apply, then check whether Carol already made each one's point.

An item applies only if all of these are true:
- Its "When" clearly applies to what the person asked in their latest message, or to the situation they have described. Being about Medicare in general is not enough.
- It does not depend on something Carol just asked the person and doesn't know yet.
- It does not contradict what the person said about their situation.

For each applicable item, quote where Carol gave the person the actionable point in this or an earlier answer. Accept equivalent wording in either language. A mention of the topic alone is insufficient if it leaves out a condition, risk or next step that would change this person's decision. In that case leave the quote empty so the verified detail is added. Do not add an item just for a difference in phrasing.

List at most ${MAX_ADDED + 2} items, most important first. Listing none is common and fine. Never list items for greetings, thanks, or questions that are not about Medicare.`;

const listText = (items: MustCoverItem[]) => items.map((i) => `${i.id} | When: ${i.when} | Point: ${i.en}`).join('\n');

/** The check request. Fixed rules and list first, so the provider can cache them across requests. */
export function checkRequest(conversation: string, model: string, client: string, items = MUST_COVER): Record<string, unknown> {
  return {
    model,
    input: [
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `${CHECK_RULES}\n\nMust cover list:\n${listText(items)}` }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: conversation }] },
    ],
    tools: [{
      type: 'function', name: 'add_details', strict: true,
      description: 'The must-cover items that apply, each with the words where Carol already made its point (empty if she never did).',
      parameters: {
        type: 'object', additionalProperties: false, required: ['items'],
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['id', 'already_said'],
              properties: { id: { type: 'string', enum: items.map((i) => i.id) }, already_said: { type: 'string' } },
            },
          },
        },
      },
    }],
    tool_choice: { type: 'function', name: 'add_details' },
    reasoning: { effort: 'low' },
    max_output_tokens: 1200,
    prompt_cache_key: 'carol-check-v1',
    safety_identifier: client,
  };
}

/** What the checker sees: recent conversation, saved profile facts, the latest message and Carol's answer. */
export function checkConversation(req: Pick<ChatRequest, 'history' | 'profile' | 'message' | 'summary' | 'audience'>, answer: string): string {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const parts: string[] = [];
  if (req.summary) parts.push(`Summary of earlier conversation:\n${clip(req.summary, 3000)}`);
  for (const t of req.history.slice(-HISTORY_TURNS)) parts.push(`${t.role === 'user' ? 'PERSON' : 'CAROL'}: ${clip(t.text.replace(CITATION, ''), 2500)}`);
  if (req.audience === 'counselor') parts.push('The PERSON is a counselor asking about a client; items apply to the client.');
  parts.push(profileMessage(req.profile, req.audience));
  parts.push(`PERSON (latest): ${clip(req.message || '(photo)', 2000)}`);
  parts.push(`CAROL (latest answer):\n${clip(answer.replace(CITATION, ''), 6000)}`);
  return parts.join('\n\n');
}

export interface CheckStats { input: number; output: number; cached: number; tools: string[] }

/** Returns the answer with added detail, or null if nothing needs adding (or the check failed or was too slow). */
export async function checkAnswer(env: Env, req: ChatRequest, answer: string, ctx: ToolContext, client: string, signal: AbortSignal, stats: CheckStats): Promise<{ text: string; added: string[] } | null> {
  const abort = new AbortController();
  const onAbort = () => abort.abort();
  signal.addEventListener('abort', onAbort);
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await createResponse(env, checkRequest(checkConversation(req, answer), env.CHECK_MODEL ?? env.COMPACT_MODEL ?? env.COUNSEL_MODEL, client), {}, abort.signal);
    stats.input += res.usage?.input_tokens ?? 0;
    stats.output += res.usage?.output_tokens ?? 0;
    stats.cached += res.usage?.input_tokens_details?.cached_tokens ?? 0;
    const call = res.output.find((o) => o.type === 'function_call') as { arguments?: string } | undefined;
    const listed = (JSON.parse(call?.arguments || '{}').items ?? []) as { id: string; already_said?: string }[];
    const ids = [...new Set(listed.filter((x) => !x.already_said?.trim()).map((x) => x.id))].filter((id) => MUST_COVER_IDS.includes(id)).slice(0, MAX_ADDED);
    const covered = listed.filter((x) => x.already_said?.trim()).map((x) => x.id);
    stats.tools.push(`check:+${ids.join('+') || 'none'}:covered=${covered.join('+') || 'none'}:${Date.now() - started}ms`);
    if (!ids.length) return null;
    const texts = await Promise.all(ids.map((id) => renderItem(ctx, MUST_COVER.find((i) => i.id === id)!, req.language)));
    // Must-cover text speaks to the beneficiary; for a counselor it is wording to share with the client.
    if (req.audience === 'counselor') for (let i = 0; i < texts.length; i++) texts[i] = `${req.language === 'es' ? '**Para su cliente:**' : '**For your client:**'} ${texts[i]}`;
    return { text: addDetails(answer, texts.join('\n\n'), req.language), added: ids };
  } catch (e) {
    console.log(JSON.stringify({ evt: 'check_error', ms: Date.now() - started, ...errorFacts(e) }));
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}
