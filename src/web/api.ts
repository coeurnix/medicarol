import type { Audience, ChatEvent, ChatRequest, Lang, SourceRef } from '../shared/types';

let accessCode = '';
export function setAccessCode(code: string | undefined) { accessCode = code ?? ''; }

function headers(): Record<string, string> {
  return { 'Content-Type': 'application/json', ...(accessCode ? { 'x-access-code': accessCode } : {}), ...(visit ? { 'x-mg-visit': visit.token } : {}) };
}

// Visits (see worker/visit.ts): when the server uses Cloudflare Turnstile, an invisible check runs before the first
// request of a visit, and the signed visit token it earns goes with every request. Kept for this tab only.
let siteKey: string | null = null;
let visit: { token: string; expires: number } | null = (() => {
  try { const v = JSON.parse(sessionStorage.getItem('mg.visit') ?? 'null'); return v && v.expires > Date.now() + 60_000 ? v : null; } catch { return null; }
})();
let starting: Promise<void> | null = null;

declare global {
  interface Window { turnstile?: { render: (el: HTMLElement, o: Record<string, unknown>) => string; execute: (id: string) => void; remove: (id: string) => void } }
}

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new ApiError(0, 'visit_script', 'Check failed to load.'));
    document.head.appendChild(s);
  });
}

function turnstileToken(key: string): Promise<string> {
  return loadTurnstile().then(() => new Promise<string>((resolve, reject) => {
    const el = document.createElement('div');
    el.className = 'visually-hidden';
    document.body.appendChild(el);
    const done = () => setTimeout(() => { try { window.turnstile!.remove(id); } catch { /* gone */ } el.remove(); }, 0);
    const timer = setTimeout(() => { done(); reject(new ApiError(0, 'visit_timeout', 'Check timed out.')); }, 20_000);
    const id = window.turnstile!.render(el, {
      sitekey: key,   // an invisible widget runs as soon as it is rendered
      callback: (token: string) => { clearTimeout(timer); done(); resolve(token); },
      'error-callback': () => { clearTimeout(timer); done(); reject(new ApiError(0, 'visit_check', 'Check failed.')); },
    });
  }));
}

async function ensureVisit(): Promise<void> {
  if (!siteKey || (visit && visit.expires > Date.now() + 60_000)) return;
  starting ??= (async () => {
    const token = await turnstileToken(siteKey!);
    const res = await ensureOk(await fetch('/api/visit', { method: 'POST', headers: headers(), body: JSON.stringify({ token }) }));
    visit = await res.json<{ visit: string; expires: number }>().then((v) => ({ token: v.visit, expires: v.expires }));
    sessionStorage.setItem('mg.visit', JSON.stringify(visit));
  })().finally(() => { starting = null; });
  return starting;
}

/** fetch for API calls: starts a visit first if needed, and once more if the server says the visit has ended. */
async function api(path: string, init: RequestInit): Promise<Response> {
  await ensureVisit();
  let res = await fetch(path, { ...init, headers: headers() });
  if (res.status === 401 && siteKey) {
    const code = await res.clone().json<{ error?: { code?: string } }>().then((j) => j.error?.code, () => undefined);
    if (code === 'visit_required') {
      visit = null; sessionStorage.removeItem('mg.visit');
      await ensureVisit();
      res = await fetch(path, { ...init, headers: headers() });
    }
  }
  return ensureOk(res);
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

async function ensureOk(res: Response): Promise<Response> {
  if (res.ok) return res;
  let code = 'server', message = `HTTP ${res.status}`;
  try { const j = await res.json<{ error?: { code: string; message: string } }>(); code = j.error?.code ?? code; message = j.error?.message ?? message; } catch { /* not JSON */ }
  throw new ApiError(res.status, code, message);
}

export type VoiceBackend = 'openai' | 'gemini';
export interface AppConfig {
  preview: boolean; accessCodeRequired: boolean; dataRelease?: { id: string; created_at: string } | null; turnstile?: string | null; email?: { from: string } | null;
  /** Which voice conversation the server offers, and whether this page may pick the other one (preview). */
  voice?: { backend: VoiceBackend; switchable: boolean };
}

export async function getConfig(): Promise<AppConfig> {
  const c = await (await ensureOk(await fetch('/api/config'))).json<AppConfig>();
  siteKey = c.turnstile ?? null;
  return c;
}

export async function checkAccessCode(code: string): Promise<boolean> {
  const res = await fetch('/api/access', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-access-code': code }, body: '{}' });
  return res.ok;
}

/** Stream a counseling answer. Calls onEvent for each server event; resolves when the stream ends. */
export async function chat(req: ChatRequest, onEvent: (e: ChatEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await api('/api/chat', { method: 'POST', body: JSON.stringify(req), signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).replace(/^data:\s?/, '');
      buf = buf.slice(i + 2);
      if (line) { try { onEvent(JSON.parse(line) as ChatEvent); } catch { /* ignore malformed */ } }
    }
  }
}

// Read-aloud signatures: /api/chat signs each unit of Carol's answer it may be asked to speak (worker/speechsig.ts).
const sigs = new Map<string, string>();
const waiting = new Map<string, (() => void)[]>();
export function registerSpeech(items: { text: string; sig: string }[] | undefined): void {
  for (const { text, sig } of items ?? []) {
    sigs.set(text, sig);
    for (const w of waiting.get(text) ?? []) w();
    waiting.delete(text);
  }
}
/** The signature for a unit; while an answer streams it can arrive just after the text, so wait briefly. */
function signatureFor(text: string, signal: AbortSignal): Promise<string | undefined> {
  const now = sigs.get(text);
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); resolve(sigs.get(text)); };
    const timer = setTimeout(done, 8000);
    signal.addEventListener('abort', done, { once: true });
    waiting.set(text, [...(waiting.get(text) ?? []), done]);
  });
}

/** Fetch spoken audio for a piece of text. Yields PCM16 24 kHz chunks; returns the transcript of what was spoken. */
export async function* speech(text: string, language: Lang, signal: AbortSignal): AsyncGenerator<Int16Array, string> {
  const sig = await signatureFor(text, signal);
  const res = await api('/api/speech', { method: 'POST', body: JSON.stringify({ text, language, sig }), signal });
  const reader = res.body!.getReader();
  let buf = new Uint8Array(0);
  let transcript = '';
  let carry: Uint8Array = new Uint8Array(0);
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const merged = new Uint8Array(buf.length + value.length);
    merged.set(buf); merged.set(value, buf.length);
    buf = merged;
    while (buf.length >= 5) {
      const len = new DataView(buf.buffer, buf.byteOffset + 1, 4).getUint32(0);
      if (buf.length < 5 + len) break;
      const type = buf[0];
      const payload = buf.slice(5, 5 + len);
      buf = buf.slice(5 + len);
      if (type === 1) {
        const bytes = new Uint8Array(carry.length + payload.length);
        bytes.set(carry); bytes.set(payload, carry.length);
        const even = bytes.length - (bytes.length % 2);
        carry = bytes.slice(even);
        yield new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + even));
      } else if (type === 2) {
        transcript = new TextDecoder().decode(payload);
      } else if (type === 3) {
        throw new Error(new TextDecoder().decode(payload));
      }
    }
  }
  return transcript;
}

/** Diagnostics when a voice conversation ends (counts only). Budgets are charged on the server. */
export function reportVoiceUsage(report: { seconds: number; errors: number; reason: string }): void {
  fetch('/api/voice/usage', { method: 'POST', headers: headers(), body: JSON.stringify(report), keepalive: true }).catch(() => {});
}

export async function startVoiceSession(sdp: string, language: Lang, audience: Audience = 'self'): Promise<{ id: string; sdp: string }> {
  return (await api('/api/voice/session', { method: 'POST', body: JSON.stringify({ sdp, language, audience, backend: 'openai' }) })).json();
}

/** Gemini voice: a one-minute ticket for opening the voice WebSocket (see worker/gemini/ticket.ts). */
export async function startLiveSession(language: Lang, audience: Audience = 'self'): Promise<{ ticket: string; backend: VoiceBackend }> {
  return (await api('/api/voice/session', { method: 'POST', body: JSON.stringify({ language, audience, backend: 'gemini' }) })).json();
}

/** One exchange as sent to /api/email: the question and Carol's answer, with the signature /api/chat gave them. */
export interface EmailTurn { q: string; a: string; at?: string; sources?: SourceRef[]; sig: string }

/** Email the conversation (see worker/email.ts). Resolves with the address it was sent to. */
export async function emailTranscript(req: { to: string; language: Lang; audience: Audience; timeZone?: string; turns: EmailTurn[] }): Promise<{ sent: string }> {
  return (await api('/api/email', { method: 'POST', body: JSON.stringify(req) })).json();
}
