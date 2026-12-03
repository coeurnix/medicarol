// Carol's tools (tools/index.ts, OpenAI JSON schema) as Gemini function declarations (OpenAPI-style schema).

import { TOOL_DEFINITIONS } from '../tools/index';

type Schema = Record<string, unknown>;

/** OpenAI strict JSON schema -> Gemini Schema: upper-case types, ["x","null"] -> nullable, no additionalProperties. */
export function toGeminiSchema(s: Schema): Schema {
  const out: Schema = {};
  let type = s.type;
  if (Array.isArray(type)) {
    const real = type.filter((t) => t !== 'null');
    if (real.length < type.length) out.nullable = true;
    type = real[0];
  }
  if (typeof type === 'string') out.type = type.toUpperCase();
  if (typeof s.description === 'string') out.description = s.description;
  if (Array.isArray(s.enum)) out.enum = s.enum.map(String);
  if (s.items && typeof s.items === 'object') out.items = toGeminiSchema(s.items as Schema);
  if (s.properties && typeof s.properties === 'object') {
    out.properties = Object.fromEntries(Object.entries(s.properties as Record<string, Schema>).map(([k, v]) => [k, toGeminiSchema(v)]));
    // Strict OpenAI schemas list every property as required and use null for "not given"; Gemini can simply omit them.
    const required = ((s.required as string[] | undefined) ?? []).filter((k) => {
      const p = (s.properties as Record<string, Schema>)[k];
      return p && !(Array.isArray(p.type) && p.type.includes('null'));
    });
    if (required.length) out.required = required;
  }
  return out;
}

/** Tools a voice conversation can use: all of Carol's, except tap-to-answer replies (there is nothing to tap). */
export const VOICE_TOOL_NAMES = TOOL_DEFINITIONS.map((t) => t.name).filter((n) => n !== 'suggest_replies');

/**
 * `blocking`: Gemini waits for the result before speaking again (fast mode only). Non-blocking calls let it keep
 * talking, and in evaluation (2026-12-02) it then answered from memory first and again once results arrived.
 */
export function geminiFunctionDeclarations(blocking: boolean): Schema[] {
  return TOOL_DEFINITIONS.filter((t) => VOICE_TOOL_NAMES.includes(t.name)).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: toGeminiSchema(t.parameters as Schema),
    behavior: blocking ? 'BLOCKING' : 'NON_BLOCKING',
  }));
}

/** Tool results without source codes ([S3]): spoken answers don't cite, and the app lists the sources itself. */
export function withoutCodes(result: unknown): unknown {
  return JSON.parse(JSON.stringify(result ?? null).replace(/\s?\[S\d+(?:\s*[,;]\s*S\d+)*\]/g, '').replace(/"S\d+"/g, '""'));
}
