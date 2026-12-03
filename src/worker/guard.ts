// Abuse and cost protection: optional access code (preview), rate limits, daily budgets, and request validation.
// Nothing here stores personal information: clients are identified by a salted, daily-rotating hash.

import type { Env } from './env';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Daily-rotating pseudonymous client id (cannot be reversed to an IP address without the secret salt). */
export async function clientId(request: Request, env: Env): Promise<string> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';
  const data = new TextEncoder().encode(`${env.HASH_SALT ?? 'dev-salt'}|${today()}|${ip}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

/** Preview deployments can be gated behind an access code: only when PREVIEW_ACCESS_CODE is set. */
export function checkAccess(request: Request, env: Env): void {
  if (env.KEY_PROFILE === 'private') return;
  const expected = env.PREVIEW_ACCESS_CODE;
  if (!expected) return;
  const given = request.headers.get('x-access-code') ?? '';
  if (!timingSafeEqual(given.trim().toLowerCase(), expected.trim().toLowerCase())) {
    throw new HttpError(401, 'access_code', 'A preview access code is required.');
  }
}

/** Refuse to serve AI endpoints from a production deployment that is not using the private key profile. */
export function checkKeyProfile(env: Env, isProductionHost: boolean): void {
  // The development (data-sharing) key profile may only run on the preview host or locally.
  if (isProductionHost && env.KEY_PROFILE !== 'private') {
    throw new HttpError(503, 'key_profile', 'This deployment is not configured for real user data.');
  }
  if (!env.OPENAI_API_KEY) throw new HttpError(503, 'not_configured', 'The AI service is not configured.');
}

export async function rateLimit(limiter: RateLimit, key: string): Promise<void> {
  const { success } = await limiter.limit({ key });
  if (!success) throw new HttpError(429, 'rate_limited', 'Too many requests. Please wait a moment and try again.');
}

type Metric = 'tokens' | 'voice_seconds' | 'speech_chars' | 'emails' | 'searches';

/** A daily-rotating pseudonym for budgets (never the raw value). */
export async function pseudonym(env: Env, value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.HASH_SALT ?? 'dev-salt'}|${today()}|${value}`));
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** An optional daily limit from a setting: unset, empty or 0 means no limit. */
export function optionalLimit(v: string | undefined, scale = 1): number {
  const n = Number(v);
  return v && n > 0 ? n * scale : Infinity;
}

/** Refuse when the visitor (or, if a service-wide limit is set, the whole service) has used up today's budget. */
export async function checkBudget(env: Env, client: string, metric: Metric, globalLimit: number, clientLimit: number): Promise<void> {
  const day = today();
  const rows = await env.DB.prepare(`SELECT client, ${metric} AS used FROM usage_daily WHERE day = ? AND client IN (?, '*')`).bind(day, client).all<{ client: string; used: number }>();
  for (const r of rows.results) {
    if (r.client === '*' && r.used >= globalLimit) {
      console.log(JSON.stringify({ evt: 'budget_exhausted', metric, used: r.used, limit: globalLimit }));
      throw new HttpError(429, 'budget_global', 'MediCarol has reached its daily limit.');
    }
    // For alerts: search Workers Logs for evt "budget_high" (the whole service is past 80% of a daily budget).
    if (r.client === '*' && r.used >= globalLimit * 0.8) console.log(JSON.stringify({ evt: 'budget_high', metric, used: r.used, limit: globalLimit }));
    if (r.client === client && r.used >= clientLimit) throw new HttpError(429, 'budget_client', 'You have reached the daily limit for this device.');
  }
}

export type { Metric };

export async function addUsage(env: Env, client: string, metric: Metric, amount: number): Promise<void> {
  if (!amount) return;
  const day = today();
  const sql = `INSERT INTO usage_daily (day, client, ${metric}) VALUES (?, ?, ?)
               ON CONFLICT(day, client) DO UPDATE SET ${metric} = ${metric} + excluded.${metric}`;
  await env.DB.batch([env.DB.prepare(sql).bind(day, client, amount), env.DB.prepare(sql).bind(day, '*', amount)]);
}

export async function readJson<T>(request: Request, maxBytes: number): Promise<T> {
  const len = Number(request.headers.get('content-length') ?? 0);
  if (len > maxBytes) throw new HttpError(413, 'too_large', 'Request is too large.');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', 'Request is too large.');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, 'bad_json', 'Invalid request.');
  }
}
