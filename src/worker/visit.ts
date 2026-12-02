// Visits: a short-lived, signed token issued after an invisible Cloudflare Turnstile check, so budgets belong to a
// visit in a real browser rather than to an IP address (a library or clinic shares one address; changing addresses
// would otherwise reset a budget). The token holds only a random id and an expiry. Minting visits is limited per
// IP address per day, and the service-wide budgets still cap everything.

import type { Env } from './env';
import { HttpError, today } from './guard';

const VISIT_HOURS = 12;
const VISITS_PER_IP_PER_DAY = 40;

export function turnstileOn(env: Env): boolean {
  return !!env.TURNSTILE_SECRET && !!env.TURNSTILE_SITE_KEY;
}

async function mac(env: Env, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${env.HASH_SALT ?? 'dev-salt'}|visit`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** POST /api/visit { token }: check Turnstile, then issue a visit token. */
export async function startVisit(request: Request, env: Env, ipClient: string): Promise<Response> {
  const { token } = await request.json<{ token?: string }>().catch(() => ({ token: undefined }));
  if (!token || typeof token !== 'string' || token.length > 4096) throw new HttpError(400, 'visit_token', 'Missing check.');
  const used = await env.DB.prepare('SELECT visits FROM usage_daily WHERE day = ? AND client = ?').bind(today(), `ip:${ipClient}`).first<{ visits: number }>();
  if ((used?.visits ?? 0) >= VISITS_PER_IP_PER_DAY) throw new HttpError(429, 'budget_client', 'Too many visits from this network today.');
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET!);
  form.append('response', token);
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) form.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form, signal: AbortSignal.timeout(8000) });
  const out = await res.json<{ success: boolean; 'error-codes'?: string[] }>().catch(() => ({ success: false, 'error-codes': ['unreadable'] }));
  if (!out.success) {
    console.log(JSON.stringify({ evt: 'visit_rejected', codes: (out['error-codes'] ?? []).slice(0, 3) }));
    throw new HttpError(403, 'visit_rejected', "We couldn't confirm this browser. Please reload the page and try again.");
  }
  await env.DB.prepare(`INSERT INTO usage_daily (day, client, visits) VALUES (?, ?, 1)
    ON CONFLICT(day, client) DO UPDATE SET visits = visits + 1`).bind(today(), `ip:${ipClient}`).run();
  const id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const exp = Date.now() + VISIT_HOURS * 3600_000;
  return Response.json({ visit: `${id}.${exp}.${await mac(env, `${id}.${exp}`)}`, expires: exp }, { headers: { 'Cache-Control': 'no-store' } });
}

/** True when the request carries our own SERVICE_TOKEN (smoke tests, evaluations). */
export async function isService(request: Request, env: Env): Promise<boolean> {
  const service = request.headers.get('x-mg-service');
  return !!(service && env.SERVICE_TOKEN && service.length === env.SERVICE_TOKEN.length && (await mac(env, service)) === (await mac(env, env.SERVICE_TOKEN)));
}

/**
 * The visit id from the x-mg-visit header, if it is genuine and current. Our own automated checks (smoke tests,
 * evaluations) can't pass Turnstile, which is the point of it; they send the SERVICE_TOKEN secret instead.
 */
export async function visitId(request: Request, env: Env): Promise<string | null> {
  if (await isService(request, env)) return 'service';
  const v = request.headers.get('x-mg-visit') ?? '';
  const [id, exp, sig] = v.split('.');
  if (!id || !exp || !sig || !/^[0-9a-f]{24}$/.test(id) || !(Number(exp) > Date.now())) return null;
  return (await mac(env, `${id}.${exp}`)) === sig ? id : null;
}
