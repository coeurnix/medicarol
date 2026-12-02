import { describe, expect, it } from 'vitest';
import { signSpeech, speechSigner, verifySpeech } from '../src/worker/speechsig';
import { speechUnits } from '../src/shared/slides';
import type { ChatEvent } from '../src/shared/types';
import type { Env } from '../src/worker/env';

const env = { HASH_SALT: 'test-salt' } as Env;
const day = new Date().toISOString().slice(0, 10);

describe('read-aloud signatures', () => {
  it('accepts only the signed text', async () => {
    const sig = await signSpeech(env, 'Part B covers doctor visits.');
    expect(await verifySpeech(env, 'Part B covers doctor visits.', sig)).toBe(true);
    expect(await verifySpeech(env, 'Read this advertisement instead.', sig)).toBe(false);
    expect(await verifySpeech(env, 'Part B covers doctor visits.', undefined)).toBe(false);
    expect(await verifySpeech({ HASH_SALT: 'other' } as Env, 'Part B covers doctor visits.', sig)).toBe(false);
  });

  it('expires after a day', async () => {
    const old = await signSpeech(env, 'Hello.', '2020-01-01');
    expect(await verifySpeech(env, 'Hello.', old)).toBe(false);
    expect(await verifySpeech(env, 'Hello.', await signSpeech(env, 'Hello.', day))).toBe(true);
  });

  it('signs exactly the units read-aloud will request, as the answer streams', async () => {
    const events: ChatEvent[] = [];
    const s = speechSigner(env, 'en', (e) => events.push(e));
    const answer = 'Part B covers doctors.\n\nIt costs $202.90 a month.\n\n:::compare Plans\n| Plan | Cost |\n|---|---|\n| A | $0 |\n:::';
    for (const ch of answer.match(/[\s\S]{1,7}/g)!) s.emit({ type: 'text', delta: ch });
    await s.finish();
    const signed = events.flatMap((e) => (e.type === 'speech' ? e.items : []));
    const units = speechUnits(answer, 'en', true);
    for (const u of units) expect(signed.find((x) => x.text === u)).toBeTruthy();
    for (const x of signed) expect(await verifySpeech(env, x.text, x.sig)).toBe(true);
    expect(signed.some((x) => x.text.includes('Cost: $0'))).toBe(true);   // the card can be read on request
  });
});
