import { citedIds } from '../../shared/speech';
import type { Env } from '../env';
import { DIRECTORY_SOURCES } from './networks';
import type { Lang, Profile, ProfileUpdate, QuickReply, SourceRef } from '../../shared/types';

/** Per-request state shared by tools: source citations, profile updates, suggestions. */
export class ToolContext {
  private sourceIds = new Map<string, string>();   // D1 source id -> S#
  readonly profileUpdates: ProfileUpdate[] = [];
  suggestions: QuickReply[] = [];
  statusLines: string[] = [];

  constructor(public env: Env, public language: Lang, public profile: Profile, public today: string) {}

  /** The plan year people usually mean: next year during fall Open Enrollment, otherwise this year. */
  get defaultYear(): number {
    const [y, m, d] = this.today.split('-').map(Number) as [number, number, number];
    return m > 10 || (m === 10 && d >= 1) ? y + 1 : y;
  }

  get currentYear(): number {
    return Number(this.today.slice(0, 4));
  }

  /** The Part D dataset loaded for a year (monthly PUF when present, otherwise the quarterly SPUF). */
  async partdSourceId(year: number): Promise<string> {
    const r = await this.env.DB.prepare('SELECT id FROM source WHERE id IN (?, ?)').bind(`cms-partd-puf-${year}`, `cms-partd-spuf-${year}`).all<{ id: string }>();
    return r.results.find((x) => x.id.includes('-puf-'))?.id ?? r.results[0]?.id ?? `cms-partd-puf-${year}`;
  }

  cite(sourceId: string): string {
    let s = this.sourceIds.get(sourceId);
    if (!s) {
      s = `S${this.sourceIds.size + 1}`;
      this.sourceIds.set(sourceId, s);
    }
    return s;
  }

  /** Full references for the S# codes that appear in the final answer. */
  async citedSources(answer: string): Promise<SourceRef[]> {
    const used = new Set(citedIds(answer));
    return this.refs([...this.sourceIds.entries()].filter(([, s]) => used.has(s)));
  }

  /** Every source the tools returned (for spoken answers, which carry no citation codes). */
  async allSources(): Promise<SourceRef[]> {
    return this.refs([...this.sourceIds.entries()]);
  }

  private async refs(wanted: [string, string][]): Promise<SourceRef[]> {
    if (!wanted.length) return [];
    const ids = wanted.map(([id]) => id);
    const rows = await this.env.DB.prepare(`SELECT id, title, publisher, url, published, retrieved, plan_year FROM source WHERE id IN (${ids.map(() => '?').join(',')})`)
      .bind(...ids).all<{ id: string; title: string; publisher: string; url: string; published: string | null; retrieved: string; plan_year: number | null }>();
    const byId = new Map(rows.results.map((r) => [r.id, r]));
    return wanted.map(([id, s]) => {
      const live = DIRECTORY_SOURCES[id];   // a plan's public provider directory, checked live (see networks.ts)
      if (live) return { id: s, title: live.title, publisher: live.publisher, url: live.url, date: this.today };
      const r = byId.get(id);
      return { id: s, title: r?.title ?? id, publisher: r?.publisher ?? '', url: readableUrl(r?.url ?? ''), date: r?.published ?? r?.retrieved?.slice(0, 10), year: r?.plan_year ?? undefined };
    }).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  }
}

export function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(',');
}

/** Build a safe FTS5 query from free text: quoted terms joined with OR (BM25 ranks docs matching more terms higher). */
export function ftsQuery(text: string, { prefix = false, maxTerms = 12 } = {}): string {
  const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'how', 'does', 'can', 'are', 'you', 'your', 'about', 'from', 'that', 'this', 'have', 'has',
    'una', 'que', 'del', 'los', 'las', 'por', 'para', 'con', 'como', 'qué', 'cómo', 'mi', 'el', 'la', 'de', 'en', 'is', 'do', 'my', 'me', 'i', 'a', 'an', 'of', 'to', 'in', 'or', 'y', 'o']);
  const terms = (text.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((t) => (t.length > 1 || /\d/.test(t)) && !STOP.has(t))
    .slice(0, maxTerms);
  if (!terms.length) return '';
  return [...new Set(terms)].map((t) => `"${t.replace(/"/g, '')}"${prefix && t.length >= 3 && !/^\d+$/.test(t) ? '*' : ''}`).join(' OR ');
}

/** Link people to the readable page rather than a machine-readable copy we downloaded. */
function readableUrl(url: string): string {
  const fr = /federalregister\.gov\/documents\/full_text\/\w+\/\d{4}\/\d{2}\/\d{2}\/([\w-]+)\.\w+$/.exec(url);
  if (fr) return `https://www.federalregister.gov/d/${fr[1]}`;
  return url;
}
