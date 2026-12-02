import { describe, expect, it } from 'vitest';
import { emailTurnsSchema } from '../src/worker/emailcheck';
import { answerHtml, answerText, transcriptEmail } from '../src/worker/emailrender';
import { buildMessage, encodeHeader, smtpSend, SmtpError, validAddress, type Mail, type SmtpIo } from '../src/worker/smtp';
import { signAnswer, verifyAnswer } from '../src/worker/speechsig';
import type { Env } from '../src/worker/env';

const mail: Mail = { fromAddress: 'sender@example.com', fromName: 'MediCarol', to: 'person@example.org', subject: 'Su conversación con Carol', text: 'Hola\n.\nfin', html: '<p>Hola</p>' };
const decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s+/g, '')), (c) => c.charCodeAt(0)));

describe('email message', () => {
  it('builds a text + HTML message with encoded headers', () => {
    const m = buildMessage(mail, new Date('2026-12-02T18:00:00Z'), 'abc');
    expect(m).toContain('From: MediCarol <sender@example.com>\r\n');
    expect(m).toContain('To: <person@example.org>\r\n');
    expect(m).toContain(`Subject: ${encodeHeader('Su conversación con Carol')}\r\n`);
    expect(m).toContain('Message-ID: <abc@example.com>');
    const parts = m.split('--mc-abc');
    expect(decode(parts[1]!.split('\r\n\r\n')[1]!)).toBe(mail.text);
    expect(decode(parts[2]!.split('\r\n\r\n')[1]!)).toBe(mail.html);
    expect(m.split('\r\n').every((l) => l.length <= 998)).toBe(true);
  });

  it('accepts plain addresses only (no header or recipient injection)', () => {
    expect(validAddress('a.b+c@example.co')).toBe(true);
    for (const bad of ['a@b', 'x@example.com\r\nBcc: y@example.com', 'Name <x@example.com>', 'x@example.com, y@example.com', 'x y@example.com', `${'a'.repeat(250)}@example.com`]) {
      expect(validAddress(bad), bad).toBe(false);
    }
    expect(() => buildMessage({ ...mail, to: 'x@example.com\nBcc: y@example.com' })).toThrow();
  });
});

/** A scripted SMTP server: replies in order, records what the client wrote. */
function fakeServer(replies: [number, string][], opts: { tls?: boolean } = {}) {
  const written: string[] = [];
  let tls = false;
  const io: SmtpIo = {
    async write(line) { written.push(line); },
    async read() { const r = replies.shift(); if (!r) throw new Error('no reply'); return { code: r[0], text: r[1] }; },
    startTls: opts.tls ? async () => { tls = true; } : undefined,
    async close() {},
  };
  return { io, written, tls: () => tls };
}

describe('SMTP conversation', () => {
  const cfg = { host: 'smtp.example.com', port: 465, security: 'tls' as const, user: 'sender@example.com', password: 'app pass' };

  it('logs in and sends one message over implicit TLS', async () => {
    const s = fakeServer([[220, 'ready'], [250, 'hello\nAUTH PLAIN'], [235, 'ok'], [250, 'ok'], [250, 'ok'], [354, 'go'], [250, 'queued']]);
    await smtpSend(s.io, cfg, mail);
    expect(s.written[0]).toMatch(/^EHLO /);
    expect(decode(s.written[1]!.replace('AUTH PLAIN ', ''))).toBe('\0sender@example.com\0app pass');
    expect(s.written.slice(2, 5)).toEqual(['MAIL FROM:<sender@example.com>', 'RCPT TO:<person@example.org>', 'DATA']);
    expect(s.written[5]!.endsWith('\r\n.')).toBe(true);
    expect(s.written[6]).toBe('QUIT');
  });

  it('upgrades with STARTTLS before logging in', async () => {
    const s = fakeServer([[220, 'ready'], [250, 'hi\nSTARTTLS'], [220, 'go ahead'], [250, 'hi again\nAUTH PLAIN'], [235, 'ok'], [250, 'ok'], [250, 'ok'], [354, 'go'], [250, 'queued']], { tls: true });
    await smtpSend(s.io, { ...cfg, security: 'starttls', port: 587 }, mail);
    expect(s.tls()).toBe(true);
    expect(s.written.slice(0, 3).map((l) => l.split(' ')[0])).toEqual(['EHLO', 'STARTTLS', 'EHLO']);
  });

  it('stops at a refused login', async () => {
    const s = fakeServer([[220, 'ready'], [250, 'hello'], [535, 'bad credentials']]);
    await expect(smtpSend(s.io, cfg, mail)).rejects.toThrow(SmtpError);
    expect(s.written.some((l) => l.startsWith('MAIL FROM'))).toBe(false);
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
