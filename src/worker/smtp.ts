// Sending mail over SMTP from the Worker (TCP sockets), so transcript emails can come from an ordinary mailbox, such as
// a Gmail account with an app password, without a third-party email service. Configuration (see env.ts):
//   EMAIL_FROM, EMAIL_FROM_NAME, SMTP_HOST, SMTP_PORT, SMTP_SECURITY (tls | starttls | none), SMTP_USER, SMTP_PASSWORD.
// The protocol steps are a plain function over a small reader/writer, so tests can run them against a fake server.

export interface SmtpConfig { host: string; port: number; security: 'tls' | 'starttls' | 'none'; user: string; password: string }
export interface Mail { fromAddress: string; fromName: string; to: string; subject: string; text: string; html: string }

/** One SMTP connection: write a line, read a (possibly multi-line) reply, and upgrade to TLS. */
export interface SmtpIo {
  write(line: string): Promise<void>;
  read(): Promise<{ code: number; text: string }>;
  startTls?(): Promise<void>;
  close(): Promise<void>;
}

export class SmtpError extends Error {
  constructor(public step: string, public code: number) { super(`SMTP ${step} failed (${code})`); }
}

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

/** Base64 wrapped at 76 characters, as MIME requires. */
const wrap = (s: string) => s.replace(/.{1,76}/g, '$&\r\n').trimEnd();

/** A header value that may contain non-ASCII text (RFC 2047 encoded-word). */
export function encodeHeader(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${b64(value)}?=`;
}

/** Only plain addresses: no names, no line breaks, nothing that could add headers or recipients. */
export function validAddress(s: string): boolean {
  return s.length <= 254 && /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[A-Za-z]{2,}$/.test(s);
}

/** The full message (headers and a text + HTML body), with CRLF line endings. */
export function buildMessage(mail: Mail, now = new Date(), id: string = crypto.randomUUID()): string {
  if (!validAddress(mail.to) || !validAddress(mail.fromAddress)) throw new Error('invalid address');
  const boundary = `mc-${id}`;
  const domain = mail.fromAddress.split('@')[1];
  return [
    `From: ${encodeHeader(mail.fromName.replace(/[\r\n"]/g, ''))} <${mail.fromAddress}>`,
    `To: <${mail.to}>`,
    `Subject: ${encodeHeader(mail.subject.replace(/[\r\n]/g, ' '))}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}@${domain}>`,
    'MIME-Version: 1.0',
    'Auto-Submitted: auto-generated',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(mail.text)),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(b64(mail.html)),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/** Run one SMTP session: greet, (upgrade,) log in, send one message, quit. Throws SmtpError on any refusal. */
export async function smtpSend(io: SmtpIo, cfg: SmtpConfig, mail: Mail, hello = 'medicarol.local'): Promise<void> {
  const expect = async (step: string, ok: number[]) => {
    const r = await io.read();
    if (!ok.includes(r.code)) throw new SmtpError(step, r.code);
    return r;
  };
  const cmd = async (line: string, step: string, ok: number[]) => { await io.write(line); return expect(step, ok); };
  try {
    await expect('greeting', [220]);
    let ehlo = await cmd(`EHLO ${hello}`, 'ehlo', [250]);
    if (cfg.security === 'starttls') {
      if (!/STARTTLS/i.test(ehlo.text) || !io.startTls) throw new SmtpError('starttls-offer', 0);
      await cmd('STARTTLS', 'starttls', [220]);
      await io.startTls();
      ehlo = await cmd(`EHLO ${hello}`, 'ehlo-tls', [250]);
    }
    if (cfg.user) await cmd(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.password}`)}`, 'auth', [235]);
    await cmd(`MAIL FROM:<${mail.fromAddress}>`, 'mail-from', [250]);
    await cmd(`RCPT TO:<${mail.to}>`, 'rcpt-to', [250, 251]);
    await cmd('DATA', 'data', [354]);
    // Dot-stuffing: a line starting with "." gets another "." (base64 bodies never do, headers might).
    const body = buildMessage(mail).replace(/\r\n\./g, '\r\n..');
    await cmd(`${body.replace(/\r\n$/, '')}\r\n.`, 'message', [250]);
    await io.write('QUIT').catch(() => {});
  } finally {
    await io.close().catch(() => {});
  }
}

/** A Worker TCP socket as SmtpIo. */
async function socketIo(cfg: SmtpConfig): Promise<SmtpIo> {
  const { connect } = await import('cloudflare:sockets');
  let socket = connect({ hostname: cfg.host, port: cfg.port }, { secureTransport: cfg.security === 'tls' ? 'on' : cfg.security === 'starttls' ? 'starttls' : 'off', allowHalfOpen: false });
  let reader = socket.readable.getReader();
  let writer = socket.writable.getWriter();
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let buf = '';
  return {
    async write(line) { await writer.write(enc.encode(`${line}\r\n`)); },
    async read() {
      // A reply is one or more lines "250-..." ending with "250 ..." (code, then a space).
      for (;;) {
        const lines = buf.split('\r\n');
        const done = lines.findIndex((l) => /^\d{3}( |$)/.test(l));
        if (done >= 0 && done < lines.length - 1) {
          const reply = lines.slice(0, done + 1);
          buf = lines.slice(done + 1).join('\r\n');
          return { code: Number(reply[done]!.slice(0, 3)), text: reply.join('\n') };
        }
        const { value, done: ended } = await reader.read();
        if (ended) throw new SmtpError('connection-closed', 0);
        buf += dec.decode(value, { stream: true });
      }
    },
    async startTls() {
      reader.releaseLock(); writer.releaseLock();
      socket = socket.startTls();
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
    },
    async close() { await socket.close(); },
  };
}

/** Send one email. Gives up after `timeoutMs`. */
export async function sendMail(cfg: SmtpConfig, mail: Mail, timeoutMs = 20_000): Promise<void> {
  const io = await socketIo(cfg);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { void io.close().catch(() => {}); reject(new SmtpError('timeout', 0)); }, timeoutMs); });
  try {
    await Promise.race([smtpSend(io, cfg, mail), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
