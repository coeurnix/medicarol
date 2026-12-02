import { describe, expect, it } from 'vitest';
import { counselInput } from '../src/worker/agent/run';
import { STATIC_PROMPT } from '../src/worker/agent/prompt';
import { emptyProfile, type ChatRequest } from '../src/shared/types';

const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  message: 'What is Part B?', history: [], profile: emptyProfile(), language: 'en', mode: 'text', ...over,
});
const text = (item: unknown) => ((item as { content: { text: string }[] }).content[0]!.text);

describe('prompt caching', () => {
  it('sends the fixed prompt first, unchanged, for every request', () => {
    const a = counselInput(req(), '2026-12-01', false);
    const b = counselInput(req({ language: 'es', mode: 'voice', summary: 'Earlier: asked about Part D.', history: [{ role: 'user', text: 'hi' }] }), '2027-03-15', false);
    expect(text(a[0])).toBe(STATIC_PROMPT);
    expect(text(b[0])).toBe(STATIC_PROMPT);
    expect((a[0] as unknown as { role: string }).role).toBe('developer');
  });

  it('keeps per-request details (date, language) out of the fixed prompt', () => {
    expect(STATIC_PROMPT).not.toContain('2026-12-01');
    expect(text(counselInput(req(), '2026-12-01', false)[1])).toContain('2026-12-01');
  });
});
