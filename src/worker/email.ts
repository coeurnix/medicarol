// POST /api/email: email the conversation to the address the person enters. Privacy and abuse rules:
// - Only signed exchanges are sent (question, Carol's answer and its sources, as /api/chat produced them), so nobody can
//   use MediCarol's address to send text or links of their own (see speechsig.ts).
// - The address and the conversation are used to send this one message and are not stored or logged.
// - Limits: a per-visit rate limit, and daily caps per visit and in total (counters only).

import { emailTurnsSchema } from './emailcheck';
import { transcriptEmail } from './emailrender';
import type { Env } from './env';
import { addUsage, checkBudget, HttpError, rateLimit, readJson } from './guard';
import { errorFacts } from './log';
import { sendMail, SmtpError, validAddress, type SmtpConfig } from './smtp';
import { verifyAnswer } from './speechsig';
import type { Lang } from '../shared/types';

/** The configured sender, or null when email isn't set up (the app then hides the option). */
export function emailConfig(env: Env): (SmtpConfig & { from: string; fromName: string }) | null {
  const from = env.EMAIL_FROM?.trim();
  if (!from || !env.SMTP_PASSWORD || !validAddress(from)) return null;
  const security = env.SMTP_SECURITY === 'starttls' || env.SMTP_SECURITY === 'none' ? env.SMTP_SECURITY : 'tls';
  return {
    from, fromName: env.EMAIL_FROM_NAME?.trim() || 'MediCarol',
    host: env.SMTP_HOST?.trim() || 'smtp.gmail.com', port: Number(env.SMTP_PORT) || (security === 'tls' ? 465 : 587), security,
    // Never log in over an unencrypted connection ('none' is for a local test server only).
    user: security === 'none' ? '' : env.SMTP_USER?.trim() || from, password: env.SMTP_PASSWORD,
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

  const mail = transcriptEmail(verified, { lang: language as Lang, audience, timeZone, appUrl });
  await addUsage(env, client, 'emails', 1);   // counted before sending, so failures can't be retried without limit
  const started = Date.now();
  try {
    await sendMail(cfg, { fromAddress: cfg.from, fromName: cfg.fromName, to, subject: mail.subject, text: mail.text, html: mail.html });
  } catch (e) {
    console.log(JSON.stringify({ evt: 'email_error', ms: Date.now() - started, step: e instanceof SmtpError ? e.step : undefined, code: e instanceof SmtpError ? e.code : undefined, ...errorFacts(e) }));
    throw new HttpError(502, 'email_failed', 'The email could not be sent.');
  }
  console.log(JSON.stringify({ evt: 'email', ms: Date.now() - started, turns: verified.length, dropped: parsed.turns.length - verified.length, lang: language, audience }));
  return Response.json({ sent: to }, { headers: { 'Cache-Control': 'no-store' } });
}
