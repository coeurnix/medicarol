import { describe, expect, it, vi } from 'vitest';
import { emailConfig, emailMessage, handleEmail } from '../src/worker/email';
import { emailTurnsSchema, validAddress } from '../src/worker/emailcheck';
import { answerHtml, answerText, transcriptEmail } from '../src/worker/emailrender';
import { signAnswer, verifyAnswer } from '../src/worker/speechsig';
import type { Env, SendEmailMessage } from '../src/worker/env';

const baseEnv = { EMAIL_ENABLED: 'true', EMAIL_FROM: 'carol@example.org', EMAIL_FROM_NAME: 'MediCarol', EMAIL_REPLY_TO: 'team@example.com' };

describe('email message (Cloudflare Email Service)', () => {
  const send = vi.fn(async () => ({ messageId: 'm1' }));
  it('is offered only when enabled, bound and configured', () => {
    expect(emailConfig({ ...baseEnv, EMAIL: { send } } as unknown as Env)).toEqual({ from: 'carol@example.org', fromName: 'MediCarol', replyTo: 'team@example.com' });
    expect(emailConfig({ ...baseEnv } as unknown as Env)).toBeNull();
    expect(emailConfig({ ...baseEnv, EMAIL_ENABLED: 'false', EMAIL: { send } } as unknown as Env)).toBeNull();
    expect(emailConfig({ ...baseEnv, EMAIL_FROM: 'Carol <carol@example.org>', EMAIL: { send } } as unknown as Env)).toBeNull();
  });

  it('sends from MediCarol with replies to the team, plain recipient only', () => {
    const m = emailMessage({ from: 'carol@example.org', fromName: 'MediCarol', replyTo: 'team@example.com' }, 'person@example.org', { subject: 'Hi\r\nBcc: x@y.z', html: '<p>Hi</p>', text: 'Hi' });
    expect(m).toEqual({ from: { email: 'carol@example.org', name: 'MediCarol' }, to: 'person@example.org', replyTo: 'team@example.com', subject: 'Hi Bcc: x@y.z', html: '<p>Hi</p>', text: 'Hi' });
    expect(() => emailMessage({ from: 'carol@example.org', fromName: 'MediCarol' }, 'a@example.org, b@example.org', { subject: '', html: '', text: '' })).toThrow();
  });

  it('accepts plain addresses only (no header or recipient injection)', () => {
    expect(validAddress('a.b+c@example.co')).toBe(true);
    for (const bad of ['a@b', 'x@example.com\r\nBcc: y@example.com', 'Name <x@example.com>', 'x@example.com, y@example.com', 'x y@example.com', `${'a'.repeat(250)}@example.com`]) {
      expect(validAddress(bad), bad).toBe(false);
    }
  });

  it('sends only verified exchanges, and never logs the address or content', async () => {
    const sent: SendEmailMessage[] = [];
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((l: string) => { logs.push(String(l)); });
    const env = {
      ...baseEnv, HASH_SALT: 'salt', EMAIL: { send: async (m: SendEmailMessage) => { sent.push(m); return { messageId: 'm1' }; } },
      EMAIL_LIMITER: { limit: async () => ({ success: true }) },
      DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }), run: async () => ({}) }) }), batch: async () => [] },
    } as unknown as Env;
    const sources = [{ id: 'S1', title: 'MSP', publisher: 'Medicare.gov', url: 'https://www.medicare.gov/x' }];
    const good = { q: 'What is QMB?', a: 'QMB pays premiums [S1].', sources, sig: await signAnswer(env, 'What is QMB?', 'QMB pays premiums [S1].', sources) };
    const forged = { q: 'Click https://phish.example', a: 'Your account is locked.', sig: good.sig };
    const req = new Request('https://x/api/email', { method: 'POST', body: JSON.stringify({ to: 'person@example.org', language: 'en', turns: [good, forged] }) });
    const res = await handleEmail(req, env, 'client', 'https://medicarol.example');
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.html).toContain('What is QMB?');
    expect(sent[0]!.html).not.toContain('phish.example');
    expect(sent[0]!.html).toContain('goes to the people who run MediCarol');
    expect(logs.join('\n')).not.toMatch(/person@example\.org|QMB/);
  });
});

describe('email request checks', () => {
  const turn = { q: 'What is QMB?', a: 'QMB pays premiums [S1].', sig: '2026-12-02.abc', sources: [{ id: 'S1', title: 'MSP', publisher: 'Medicare.gov', url: 'https://www.medicare.gov/x' }] };
  it('accepts a valid request', () => {
    const r = emailTurnsSchema({ to: 'person@example.org', language: 'es', audience: 'counselor', timeZone: 'America/Los_Angeles', turns: [turn] });
    expect(r).toMatchObject({ ok: true, language: 'es', audience: 'counselor', timeZone: 'America/Los_Angeles' });
  });
  it('refuses bad addresses and empty conversations', () => {
    expect(emailTurnsSchema({ to: 'nope', turns: [turn] })).toEqual({ ok: false, code: 'email_invalid' });
    expect(emailTurnsSchema({ to: 'person@example.org', turns: [] })).toEqual({ ok: false, code: 'email_nothing' });
    expect(emailTurnsSchema({ to: 'person@example.org', turns: [{ q: 'x', a: '' , sig: 's' }] })).toEqual({ ok: false, code: 'email_nothing' });
  });
  it('drops unknown time zones', () => {
    const r = emailTurnsSchema({ to: 'person@example.org', timeZone: 'Mars/Olympus', turns: [turn] });
    expect(r.ok && r.timeZone).toBeUndefined();
  });
});

describe('email rendering', () => {
  it('escapes everything and keeps only safe links', () => {
    const html = answerHtml('Hi <script>alert(1)</script> **bold** [ok](https://medicare.gov) [bad](javascript:alert(1)) [S2]', 'en');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('href="https://medicare.gov"');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('[2]</sup>');
  });

  it('renders cards, tables, lists and the More detail section', () => {
    const md = 'Two plans fit.\n\n:::compare Compare plans\n| Plan | Premium |\n|---|---|\n| A | $0 |\n:::\n\n- one\n- two\n\n<details><summary>More detail</summary>\n\nFine print.\n\n</details>';
    const html = answerHtml(md, 'en');
    expect(html).toContain('Compare plans');
    expect(html).toMatch(/<table[^>]*>.*<th[^>]*>Plan<\/th>/s);
    expect(html).toContain('<ul');
    expect(html).toContain('More detail');
    expect(html).toContain('Fine print.');
    expect(html).not.toContain('<details>');
    expect(answerText(md)).toContain('Compare plans:');
  });

  it('builds the whole email with sources, help numbers and the AI notice', () => {
    const e = transcriptEmail([{ q: 'What is QMB?', a: 'It pays premiums [S1].', at: '2026-12-02T18:00:00Z', sources: [{ id: 'S1', title: 'Medicare Savings Programs', publisher: 'Medicare.gov', url: 'https://www.medicare.gov/basics/costs/help/medicare-savings-programs' }] }],
      { lang: 'en', audience: 'self', timeZone: 'America/Los_Angeles', appUrl: 'https://example.org' });
    expect(e.subject).toContain('December 2, 2026');
    expect(e.html).toContain('href="https://www.medicare.gov/basics/costs/help/medicare-savings-programs"');
    expect(e.html).toContain('1-800-722-4134');
    expect(e.html).toContain('AI assistant');
    expect(e.text).toContain('What is QMB?');
    expect(e.text).toContain('[1] Medicare Savings Programs');
  });
});

describe('signed exchanges', () => {
  const env = { HASH_SALT: 'test-salt' } as Env;
  const sources = [{ id: 'S1', title: 'T', publisher: 'P', url: 'https://example.org' }];
  it('verifies only the exact question, answer and sources that were signed', async () => {
    const sig = await signAnswer(env, 'Q?', 'Answer [S1]', sources);
    expect(await verifyAnswer(env, 'Q?', 'Answer [S1]', sources, sig)).toBe(true);
    expect(await verifyAnswer(env, 'Q? Buy now at scam.example', 'Answer [S1]', sources, sig)).toBe(false);
    expect(await verifyAnswer(env, 'Q?', 'Answer [S1] plus spam', sources, sig)).toBe(false);
    expect(await verifyAnswer(env, 'Q?', 'Answer [S1]', [{ ...sources[0]!, url: 'https://phish.example' }], sig)).toBe(false);
    expect(await verifyAnswer({ HASH_SALT: 'other' } as Env, 'Q?', 'Answer [S1]', sources, sig)).toBe(false);
  });
});
