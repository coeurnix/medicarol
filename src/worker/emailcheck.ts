// Shape and size checks for /api/email requests (kept apart from email.ts so tests can run them without the Worker).

import type { Audience, SourceRef } from '../shared/types';

export interface CheckedTurn { q: string; a: string; at?: string; sources?: SourceRef[]; sig: string }
export type EmailRequestCheck =
  | { ok: true; to: string; language: 'en' | 'es'; audience: Audience; timeZone?: string; turns: CheckedTurn[] }
  | { ok: false; code: 'email_invalid' | 'email_nothing' };

/** Only plain addresses: no names, no line breaks, nothing that could add headers or recipients. */
export function validAddress(s: string): boolean {
  return s.length <= 254 && /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[A-Za-z]{2,}$/.test(s);
}

const MAX_TURNS = 80;
const MAX_TOTAL = 600_000;
const str = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : null);

function source(v: unknown): SourceRef | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  const id = str(s.id, 8), title = str(s.title, 500), publisher = str(s.publisher, 300), url = str(s.url, 2000);
  if (!id || title === null || publisher === null || url === null) return null;
  // Keep the object exactly as signed (same keys, same order), dropping nothing the signature covers.
  return s as unknown as SourceRef;
}

export function emailTurnsSchema(body: unknown): EmailRequestCheck {
  if (!body || typeof body !== 'object') return { ok: false, code: 'email_nothing' };
  const b = body as Record<string, unknown>;
  const to = typeof b.to === 'string' ? b.to.trim() : '';
  if (!validAddress(to)) return { ok: false, code: 'email_invalid' };
  const raw = Array.isArray(b.turns) ? b.turns.slice(-MAX_TURNS) : [];
  const turns: CheckedTurn[] = [];
  let total = 0;
  for (const t of raw) {
    if (!t || typeof t !== 'object') continue;
    const r = t as Record<string, unknown>;
    const q = str(r.q, 4100), a = str(r.a, 60_000), sig = str(r.sig, 200);
    if (q === null || !a || !sig) continue;
    const sources = r.sources === undefined ? undefined : Array.isArray(r.sources) && r.sources.length <= 40 ? r.sources.map(source) : null;
    if (sources === null || sources?.some((s) => !s)) continue;
    total += q.length + a.length;
    if (total > MAX_TOTAL) break;
    turns.push({ q, a, sig, at: str(r.at, 40) ?? undefined, sources: sources as SourceRef[] | undefined });
  }
  if (!turns.length) return { ok: false, code: 'email_nothing' };
  let timeZone = str(b.timeZone, 64) ?? undefined;
  if (timeZone) { try { new Intl.DateTimeFormat('en-US', { timeZone }); } catch { timeZone = undefined; } }
  return { ok: true, to, language: b.language === 'es' ? 'es' : 'en', audience: b.audience === 'counselor' ? 'counselor' : 'self', timeZone, turns };
}
