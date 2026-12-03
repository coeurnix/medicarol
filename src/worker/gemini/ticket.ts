// A short-lived, signed ticket that lets the browser open the voice WebSocket (/api/voice/live). Browsers can't
// send headers with a WebSocket, so the checks that need them (access code, visit, rate limit, budgets, open
// sessions) run on POST /api/voice/session, which issues the ticket. The ticket names the session and the
// (already pseudonymous) budget client, and expires after a minute.

import type { Env } from '../env';
import type { Audience, Lang } from '../../shared/types';

export interface LiveTicket { session: string; client: string; lang: Lang; audience: Audience; trace: boolean; exp: number }

const TTL_MS = 60_000;

async function mac(env: Env, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(`${env.HASH_SALT ?? 'dev-salt'}|live`), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));

export async function issueTicket(env: Env, t: Omit<LiveTicket, 'exp'>): Promise<string> {
  const body = b64url(JSON.stringify({ ...t, exp: Date.now() + TTL_MS }));
  return `${body}.${await mac(env, body)}`;
}

export async function readTicket(env: Env, ticket: string | null): Promise<LiveTicket | null> {
  if (!ticket || ticket.length > 2000) return null;
  const [body, sig] = ticket.split('.');
  if (!body || !sig || (await mac(env, body)) !== sig) return null;
  try {
    const t = JSON.parse(unb64url(body)) as LiveTicket;
    return t.exp > Date.now() ? t : null;
  } catch {
    return null;
  }
}
