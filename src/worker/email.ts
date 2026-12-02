// POST /api/email: email the conversation to the address the person enters, through Cloudflare Email Service (the
// `send_email` binding). Privacy and abuse rules:
// - Only signed exchanges are sent (question, Carol's answer and its sources, as /api/chat produced them), so nobody can
//   use MediCarol's address to send text or links of their own (see speechsig.ts).
// - The address and the conversation are used to send this one message and are not stored or logged by MediCarol.
//   No mailbox keeps a "Sent" copy. Cloudflare keeps delivery records; "Email preview" (stored message bodies) must be
//   off for the sending domain (docs/LAUNCH_CHECKLIST.md).
// - Limits: a per-visit rate limit, and daily caps per visit and in total (counters only).

import { emailTurnsSchema, validAddress } from './emailcheck';
import { transcriptEmail } from './emailrender';
import type { Env, SendEmailMessage } from './env';
import { addUsage, checkBudget, HttpError, rateLimit, readJson } from './guard';
import { errorFacts } from './log';
import { verifyAnswer } from './speechsig';
import type { Lang } from '../shared/types';

export interface EmailConfig { from: string; fromName: string; replyTo?: string }

/** The configured sender, or null when email isn't set up (the app then hides the option). */
export function emailConfig(env: Env): EmailConfig | null {
  const from = env.EMAIL_FROM?.trim();
  if (env.EMAIL_ENABLED !== 'true' || !env.EMAIL || !from || !validAddress(from)) return null;
  const replyTo = env.EMAIL_REPLY_TO?.trim();
  return { from, fromName: env.EMAIL_FROM_NAME?.trim() || 'MediCarol', replyTo: replyTo && validAddress(replyTo) ? replyTo : undefined };
}

/** The message as handed to the binding. Plain addresses only; no custom headers. */
export function emailMessage(cfg: EmailConfig, to: string, mail: { subject: string; html: string; text: string }): SendEmailMessage {
  if (!validAddress(to)) throw new Error('invalid address');
  return {
    from: { email: cfg.from, name: cfg.fromName },
    to,
    ...(cfg.replyTo ? { replyTo: cfg.replyTo } : {}),
    subject: mail.subject.replace(/[\r\n]+/g, ' '),
    html: mail.html,
    text: mail.text,
  };
}

export async function handleEmail(request: Request, env: Env, client: string, appUrl: string): Promise<Response> {
  const cfg = emailConfig(env);
  if (!cfg) throw new HttpError(503, 'email_unavailable', 'Email is not available.');
  await rateLimit(env.EMAIL_LIMITER, client);
  await checkBudget(env, client, 'emails', Number(env.DAILY_GLOBAL_EMAILS ?? 300), Number(env.DAILY_CLIENT_EMAILS ?? 5)).catch((e) => {
    throw e instanceof HttpError ? new HttpError(429, 'email_limit', e.message) : e;
  });
  const body = await readJson<unknown>(request, 700_000);
  const parsed = emailTurnsSchema(body);
  if (!parsed.ok) throw new HttpError(400, parsed.code, parsed.code === 'email_invalid' ? 'Please enter a valid email address.' : 'Nothing to send.');
  const { to, language, audience, timeZone } = parsed;

  const verified = [];
  for (const t of parsed.turns) if (await verifyAnswer(env, t.q, t.a, t.sources, t.sig)) verified.push(t);
  if (!verified.length) throw new HttpError(400, 'email_nothing', 'Nothing to send.');

  const mail = transcriptEmail(verified, { lang: language as Lang, audience, timeZone, appUrl, replies: !!cfg.replyTo });
  await addUsage(env, client, 'emails', 1);   // counted before sending, so failures can't be retried without limit
  const started = Date.now();
  try {
    await env.EMAIL!.send(emailMessage(cfg, to, mail));
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    console.log(JSON.stringify({ evt: 'email_error', ms: Date.now() - started, code: typeof code === 'string' ? code : undefined, ...errorFacts(e) }));
    if (code === 'E_RECIPIENT_SUPPRESSED') throw new HttpError(400, 'email_invalid', 'Please check the email address.');
    if (code === 'E_DAILY_LIMIT_EXCEEDED' || code === 'E_RATE_LIMIT_EXCEEDED') throw new HttpError(429, 'email_limit', 'Email is busy right now.');
    throw new HttpError(502, 'email_failed', 'The email could not be sent.');
  }
  console.log(JSON.stringify({ evt: 'email', ms: Date.now() - started, turns: verified.length, dropped: parsed.turns.length - verified.length, lang: language, audience }));
  return Response.json({ sent: to }, { headers: { 'Cache-Control': 'no-store' } });
}
