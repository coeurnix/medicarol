// Optional integration test against a real SMTP server on this machine (no TLS), for example:
//   uvx --from aiosmtpd python -m aiosmtpd -n -l 127.0.0.1:2525      (prints received messages)
//   SMTP_IT_PORT=2525 npx vitest run test/smtp-local.test.ts
// Skipped unless SMTP_IT_PORT is set.

import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { transcriptEmail } from '../src/worker/emailrender';
import { smtpSend, type SmtpIo } from '../src/worker/smtp';

const port = Number(process.env.SMTP_IT_PORT);

function nodeIo(): Promise<SmtpIo> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host: '127.0.0.1', port }, () => {
      let buf = '';
      const waiters: (() => void)[] = [];
      sock.on('data', (d) => { buf += d.toString('utf8'); waiters.splice(0).forEach((w) => w()); });
      resolve({
        async write(line) { await new Promise<void>((r) => sock.write(`${line}\r\n`, () => r())); },
        async read() {
          for (;;) {
            const lines = buf.split('\r\n');
            const done = lines.findIndex((l) => /^\d{3}( |$)/.test(l));
            if (done >= 0 && done < lines.length - 1) {
              buf = lines.slice(done + 1).join('\r\n');
              return { code: Number(lines[done]!.slice(0, 3)), text: lines.slice(0, done + 1).join('\n') };
            }
            await new Promise<void>((r) => waiters.push(r));
          }
        },
        async close() { sock.end(); },
      });
    });
    sock.on('error', reject);
  });
}

describe.skipIf(!port)('SMTP against a local server', () => {
  it('delivers a transcript email', async () => {
    const e = transcriptEmail([{ q: '¿Qué es QMB?', a: 'QMB paga primas [S1].\n\n.leading dot line', at: new Date().toISOString(),
      sources: [{ id: 'S1', title: 'Programas de ahorros', publisher: 'Medicare.gov', url: 'https://es.medicare.gov/basics/costs/help/medicare-savings-programs' }] }],
      { lang: 'es', audience: 'self', timeZone: 'America/Los_Angeles', appUrl: 'https://example.org' });
    await smtpSend(await nodeIo(), { host: '127.0.0.1', port, security: 'none', user: '', password: '' },
      { fromAddress: 'sender@example.com', fromName: 'MediCarol', to: 'person@example.org', subject: e.subject, text: e.text, html: e.html });
    expect(true).toBe(true);
  });
});
