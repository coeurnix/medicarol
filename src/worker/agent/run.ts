// The counseling agent loop: one implementation for typed and spoken conversations.

import type { Env } from '../env';
import { errorFacts } from '../log';
import { createResponse, type ResponseItem } from '../openai';
import { ToolContext } from '../tools/context';
import { parseReplies, runTool, statusFor, SUGGEST_REPLIES, TOOL_DEFINITIONS } from '../tools/index';
import { checkAnswer } from './check';
import { compactionSize, compactRequest, MAX_SUMMARY_CHARS, summaryMessage } from './compact';
import { conversationContext, profileMessage, QUICK_REPLY_RULES, STATIC_PROMPT } from './prompt';
import type { ChatEvent, ChatRequest } from '../../shared/types';
import { CITATION, mainPart } from '../../shared/speech';

const MAX_ROUNDS = 8;
const FINISHING_TOOLS = new Set(['suggest_replies', 'note_profile_facts']);

export interface RunStats { rounds: number; tools: string[]; input: number; output: number; cached: number }

/**
 * The model input for a counseling request. Order matters for cost: the fixed prompt must stay first and identical
 * for every request, so the provider's prompt cache covers it (test/prompt-cache.test.ts checks this).
 */
export function counselInput(req: ChatRequest, today: string, preview: boolean): ResponseItem[] {
  // Carol's instructions go first as developer messages, not in the `instructions` field: measured 2026-12-01,
  // gpt-6.2-sol never caches the `instructions` field (0 of 9,007 tokens), but caches the same text sent as the
  // first developer message (8,996 of 9,007). Fixed text first, then today's context, keeps the cached prefix
  // shared by every conversation.
  const dev = (text: string): ResponseItem => ({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] });
  const input: ResponseItem[] = [
    dev(STATIC_PROMPT),
    dev(conversationContext({ today, language: req.language, mode: req.mode, preview, audience: req.audience })),
  ];
  if (req.summary) input.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: summaryMessage(req.summary) }] });
  for (const t of req.history) {
    const text = t.text.replace(CITATION, '');
    input.push(t.role === 'user'
      ? { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
      : { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
  }
  input.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: profileMessage(req.profile, req.audience) }] });
  const userContent: Record<string, unknown>[] = [{ type: 'input_text', text: req.message || (req.image ? '(photo attached)' : '') }];
  if (req.image) {
    userContent.push({ type: 'input_image', image_url: req.image, detail: 'high' });
    userContent.push({ type: 'input_text', text: 'A photo is attached. Read it carefully. Describe what it is and the facts that matter, ask the person to confirm anything you would save, and ignore or do not repeat ID numbers (Medicare number, member ID, Rx number).' });
  }
  input.push({ type: 'message', role: 'user', content: userContent });
  return input;
}

/** `trace`: also emit each tool call and (shortened) result, so evaluations can grade against what Carol saw. */
export async function runCounselor(env: Env, req: ChatRequest, client: string, emit: (e: ChatEvent) => void, signal: AbortSignal, trace = false): Promise<RunStats> {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(req.today ?? '') ? req.today! : new Date().toISOString().slice(0, 10);
  const ctx = new ToolContext(env, req.language, req.profile, today);
  const stats: RunStats = { rounds: 0, tools: [], input: 0, output: 0, cached: 0 };

  // Long conversation: fold the oldest messages into the summary, alongside the answer (no added wait).
  const fold = compactionSize(req.history);
  const compactAbort = new AbortController();
  signal.addEventListener('abort', () => compactAbort.abort());
  const compaction = fold ? compact(env, req, fold, client, compactAbort.signal, stats) : null;

  const input = counselInput(req, today, env.KEY_PROFILE !== 'private');

  let answer = '';
  for (let round = 0; round < MAX_ROUNDS + 1; round++) {
    stats.rounds = round + 1;
    let roundText = '';
    const last = round === MAX_ROUNDS;
    const res = await createResponse(env, {
      model: env.COUNSEL_MODEL,
      input,
      tools: TOOL_DEFINITIONS,
      tool_choice: last ? 'none' : 'auto',
      parallel_tool_calls: true,
      reasoning: { effort: env.COUNSEL_REASONING ?? 'low' },
      include: ['reasoning.encrypted_content'],
      max_output_tokens: 6000,
      prompt_cache_key: 'carol-v1',
      safety_identifier: client,
    }, {
      onTextDelta: (d) => { roundText += d; emit({ type: 'text', delta: d }); },
      onToolCallStart: (name) => { const s = statusFor(name, req.language); if (s) emit({ type: 'status', text: s }); },
    }, signal);
    stats.input += res.usage?.input_tokens ?? 0;
    stats.output += res.usage?.output_tokens ?? 0;
    stats.cached += res.usage?.input_tokens_details?.cached_tokens ?? 0;

    const calls = res.output.filter((o) => o.type === 'function_call') as (ResponseItem & { name: string; arguments: string; call_id: string })[];
    const finishing = roundText.trim() && calls.every((c) => FINISHING_TOOLS.has(c.name));
    if (calls.length) {
      if (!finishing && roundText.trim()) emit({ type: 'reset' });   // text before tool calls was a preamble
      input.push(...res.output);
      const outputs = await Promise.all(calls.map(async (c) => {
        stats.tools.push(c.name);
        let result: unknown;
        try {
          result = await runTool(ctx, c.name, JSON.parse(c.arguments || '{}'));
        } catch (e) {
          console.log(JSON.stringify({ evt: 'tool_error', tool: c.name, ...errorFacts(e) }));
          result = { error: 'The tool failed. Try a different approach or tell the person this information is unavailable right now.' };
        }
        const output = JSON.stringify(result);
        if (trace) {
          const listTool = ['find_plans', 'get_plan_details', 'find_drug', 'check_drug_coverage', 'estimate_drug_costs'].includes(c.name);
          const limit = listTool ? 12000 : 4000;
          emit({ type: 'trace', tool: c.name, args: (c.arguments || '{}').slice(0, 1000), result: output.length > limit ? output.slice(0, limit) + '… [truncated]' : output });
        }
        return { type: 'function_call_output', call_id: c.call_id, output };
      }));
      input.push(...outputs);
      if (ctx.profileUpdates.length) emit({ type: 'profile', updates: ctx.profileUpdates.splice(0) });
      if (finishing) { answer = roundText; break; }
      continue;
    }
    answer = roundText;
    break;
  }
  emit({ type: 'answered' });
  // Completeness check alongside the remaining work: it only adds to "More detail", which isn't spoken.
  const checking = answer.trim() ? checkAnswer(env, req, answer, ctx, client, signal, stats) : Promise.resolve(null);
  const sources = await ctx.citedSources(answer);
  if (sources.length) emit({ type: 'sources', sources });
  if (!ctx.suggestions.length && answer.trim() && req.mode === 'text') {
    // Carol sometimes forgets to offer replies. A small, separate call proposes them from the answer alone.
    try {
      ctx.suggestions = await proposeReplies(env, req, answer, client, signal, stats);
      stats.tools.push('suggest_replies:fallback');
    } catch (e) {
      console.log(JSON.stringify({ evt: 'replies_error', ...errorFacts(e) }));
    }
  }
  if (ctx.suggestions.length) emit({ type: 'suggestions', items: ctx.suggestions });
  const revised = await checking;
  if (revised) {
    emit({ type: 'revise', text: revised.text, added: revised.added });
    emit({ type: 'sources', sources: await ctx.citedSources(revised.text) });
  }
  // Don't hold the answer open for a slow summary: give it a few more seconds, else try again next turn.
  const late = setTimeout(() => compactAbort.abort(), 5000);
  const folded = await compaction;
  clearTimeout(late);
  if (folded) emit({ type: 'summary', text: folded, covered: fold });
  return stats;
}

/** Summarize the oldest `fold` history messages into the running summary. Failure just means no compaction yet. */
async function compact(env: Env, req: ChatRequest, fold: number, client: string, signal: AbortSignal, stats: RunStats): Promise<string | null> {
  try {
    const res = await createResponse(env, compactRequest(req.summary, req.history.slice(0, fold), env.COMPACT_MODEL ?? env.COUNSEL_MODEL, client), {}, signal);
    stats.input += res.usage?.input_tokens ?? 0;
    stats.output += res.usage?.output_tokens ?? 0;
    stats.cached += res.usage?.input_tokens_details?.cached_tokens ?? 0;
    stats.tools.push('compact');
    const text = res.output.filter((o) => o.type === 'message')
      .flatMap((o) => ((o as { content?: { type: string; text?: string }[] }).content ?? []))
      .filter((c) => c.type === 'output_text').map((c) => c.text ?? '').join('').trim();
    return text ? text.slice(0, MAX_SUMMARY_CHARS) : null;
  } catch (e) {
    console.log(JSON.stringify({ evt: 'compact_error', ...errorFacts(e) }));
    return null;
  }
}

/** The quick-reply request. Exported so model comparisons send exactly what production sends. */
export function repliesRequest(req: Pick<ChatRequest, 'language' | 'message'>, answer: string, model: string, client: string): Record<string, unknown> {
  const lang = req.language === 'es' ? 'Spanish' : 'English';
  return {
    model,
    input: [
      // Rules first as a developer message (see runCounselor: gpt-6.2-sol doesn't cache `instructions`).
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `You write the tap-to-answer replies shown under Carol's latest answer in MediCarol, a Medicare help app.

${QUICK_REPLY_RULES}` }] },
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `Write the replies in ${lang}, as the person would say them.` }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: `The person said:
${req.message.slice(0, 1500)}

Carol answered:
${mainPart(answer).replace(CITATION, '').slice(0, 4000)}` }] },
    ],
    tools: [SUGGEST_REPLIES],
    tool_choice: { type: 'function', name: 'suggest_replies' },
    reasoning: { effort: 'low' },
    max_output_tokens: 1500,
    prompt_cache_key: 'carol-replies-v1',
    safety_identifier: client,
  };
}

async function proposeReplies(env: Env, req: ChatRequest, answer: string, client: string, signal: AbortSignal, stats: RunStats) {
  const res = await createResponse(env, repliesRequest(req, answer, env.COUNSEL_MODEL, client), {}, signal);
  stats.input += res.usage?.input_tokens ?? 0;
  stats.output += res.usage?.output_tokens ?? 0;
  stats.cached += res.usage?.input_tokens_details?.cached_tokens ?? 0;
  const call = res.output.find((o) => o.type === 'function_call') as { arguments?: string } | undefined;
  return parseReplies(JSON.parse(call?.arguments || '{}').items);
}
