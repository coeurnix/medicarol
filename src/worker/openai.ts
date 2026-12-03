// Minimal OpenAI Responses API client for Workers (streaming, stateless: store=false).

import { UpstreamError, upstreamCode } from './log';
import type { Env } from './env';

export interface ResponseItem { type: string; [k: string]: unknown }

export interface ResponseResult {
  output: ResponseItem[];
  usage: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } };
  status: string;
}

/** Tokens per model, for cost: cache reads and writes are priced differently from other input (see evals/costs.py). */
export interface ModelUsage { input: number; cached: number; write: number; output: number }
export interface UsageStats { input: number; output: number; cached: number; models?: Record<string, ModelUsage> }

/** Add one response's usage to the running totals (overall and for its model). */
export function tally(stats: UsageStats, model: string, usage: ResponseResult['usage'] | undefined): void {
  const input = usage?.input_tokens ?? 0, output = usage?.output_tokens ?? 0;
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0, write = usage?.input_tokens_details?.cache_write_tokens ?? 0;
  stats.input += input; stats.output += output; stats.cached += cached;
  const m = ((stats.models ??= {})[model] ??= { input: 0, cached: 0, write: 0, output: 0 });
  m.input += input; m.cached += cached; m.write += write; m.output += output;
}

export interface StreamHandlers {
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (name: string) => void;
}

const API = 'https://api.openai.com/v1';

export function authHeaders(env: Env): Record<string, string> {
  return { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' };
}

/** POST /v1/responses with stream=true; returns the completed response. */
export async function createResponse(env: Env, body: Record<string, unknown>, handlers: StreamHandlers = {}, signal?: AbortSignal): Promise<ResponseResult> {
  const res = await fetch(`${API}/responses`, {
    method: 'POST',
    headers: authHeaders(env),
    body: JSON.stringify({ ...body, stream: true, store: false }),
    signal,
  });
  if (!res.ok || !res.body) {
    // Keep only the status and the error code: provider messages can quote the request.
    throw new UpstreamError(res.status, upstreamCode(await res.text().catch(() => '')));
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let final: ResponseResult | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLine = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
      if (!dataLine || dataLine === '[DONE]') continue;
      let ev: { type: string; [k: string]: unknown };
      try { ev = JSON.parse(dataLine); } catch { continue; }
      switch (ev.type) {
        case 'response.output_text.delta':
          handlers.onTextDelta?.(ev.delta as string);
          break;
        case 'response.output_item.added': {
          const item = ev.item as ResponseItem;
          if (item?.type === 'function_call') handlers.onToolCallStart?.(item.name as string);
          break;
        }
        case 'response.completed':
        case 'response.incomplete':
          final = ev.response as ResponseResult;
          break;
        case 'response.failed':
        case 'error': {
          const err = (ev.response as { error?: unknown })?.error ?? (ev as { error?: unknown }).error ?? ev;
          throw new UpstreamError(200, upstreamCode({ error: err }));
        }
      }
    }
  }
  if (!final) throw new Error('OpenAI stream ended without a response');
  return final;
}
