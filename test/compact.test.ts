import { describe, expect, it } from 'vitest';
import { COMPACT_AT, compactionSize, KEEP_RECENT, summaryMessage } from '../src/worker/agent/compact';
import type { ChatTurn } from '../src/shared/types';

const convo = (n: number): ChatTurn[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}` }));

describe('compactionSize', () => {
  it('waits until the history is long enough', () => {
    expect(compactionSize(convo(0))).toBe(0);
    expect(compactionSize(convo(COMPACT_AT - 1))).toBe(0);
  });
  it('keeps the most recent messages word for word, starting with a person message', () => {
    const h = convo(COMPACT_AT);
    const n = compactionSize(h);
    expect(n).toBe(COMPACT_AT - KEEP_RECENT);
    expect(h[n]!.role).toBe('user');
    expect(h.length - n).toBeGreaterThanOrEqual(KEEP_RECENT);
  });
  it('keeps one more message rather than starting the kept part with Carol', () => {
    const h = convo(COMPACT_AT + 1);   // odd length: the naive cut would land on an assistant message
    const n = compactionSize(h);
    expect(h[n]!.role).toBe('user');
    expect(h.length - n).toBe(KEEP_RECENT + 1);
  });
  it('labels the summary for Carol', () => {
    expect(summaryMessage('- Takes metformin')).toContain('older messages themselves are not shown');
  });
});
