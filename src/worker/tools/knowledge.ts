import { ftsQuery, type ToolContext } from './context';

interface ChunkRow { id: number; source_id: string; title: string; section: string | null; body: string; language: string; plan_year: number | null; url: string | null; publisher: string; score: number }

export async function searchKnowledge(ctx: ToolContext, args: { query: string; language?: string | null; year?: number | null; limit?: number | null }) {
  const q = ftsQuery(args.query);
  if (!q) return { results: [], note: 'Empty query.' };
  const limit = Math.min(Math.max(args.limit ?? 6, 1), 10);
  const lang = args.language === 'en' || args.language === 'es' ? args.language : null;
  const rows = await ctx.env.DB.prepare(
    `SELECT c.id, c.source_id, c.title, c.section, c.body, c.language, c.plan_year, c.url, s.publisher, bm25(chunk_fts, 6.0, 3.0, 1.0) AS score
       FROM chunk_fts JOIN chunk c ON c.id = chunk_fts.rowid JOIN source s ON s.id = c.source_id
      WHERE chunk_fts MATCH ?1 ${lang ? 'AND c.language = ?2' : ''}
      ORDER BY score LIMIT 40`,
  ).bind(...(lang ? [q, lang] : [q])).all<ChunkRow>();
  // Prefer the requested plan year when given; at most two chunks per document for variety.
  const perSource = new Map<string, number>();
  const ranked = rows.results
    .map((r) => ({ r, s: r.score + (args.year && r.plan_year && r.plan_year !== args.year ? 2 : 0) }))
    .sort((a, b) => a.s - b.s)
    .map(({ r }) => r);
  const out = [];
  for (const r of ranked) {
    const n = perSource.get(r.source_id) ?? 0;
    if (n >= 2) continue;
    perSource.set(r.source_id, n + 1);
    out.push({
      source: ctx.cite(r.source_id),
      document: r.title,
      section: r.section ?? undefined,
      publisher: r.publisher,
      plan_year: r.plan_year ?? undefined,
      language: r.language,
      text: r.body.length > 1800 ? `${r.body.slice(0, 1800)}…` : r.body,
    });
    if (out.length >= limit) break;
  }
  return { results: out, note: out.length ? undefined : 'No matching passages. Try different words (English usually works best).' };
}

interface FactRow { key: string; year: number; value: number | null; text: string | null; unit: string | null; label_en: string; label_es: string; effective: string | null; source_id: string; note: string | null }

export async function getMedicareFacts(ctx: ToolContext, args: { year?: number | null; keys?: string[] | null }) {
  const year = args.year ?? ctx.defaultYear;
  const rows = await ctx.env.DB.prepare('SELECT * FROM fact WHERE year <= ? ORDER BY year DESC').bind(year).all<FactRow>();
  const latest = new Map<string, FactRow>();
  for (const r of rows.results) if (!latest.has(r.key)) latest.set(r.key, r);
  const wanted = args.keys?.length ? args.keys : [...latest.keys()];
  const facts = wanted.map((k) => latest.get(k)).filter((r): r is FactRow => !!r).map((r) => ({
    key: r.key,
    label: ctx.language === 'es' ? r.label_es : r.label_en,
    value: r.value ?? r.text,
    unit: r.unit,
    year: r.year,
    effective: r.effective ?? undefined,
    note: r.note ?? undefined,
    year_note: r.year !== year ? `Latest available figure is for ${r.year}; the ${year} figure has not been published or loaded yet.` : undefined,
    source: ctx.cite(r.source_id),
  }));
  const missing = wanted.filter((k) => !latest.has(k));
  return { year, facts, missing: missing.length ? missing : undefined, available_keys: args.keys?.length ? undefined : undefined };
}

export const FACT_KEYS_HINT = 'part_b_premium_standard, part_b_deductible, part_a_deductible, part_a_coinsurance_day_61_90, part_a_coinsurance_lifetime_reserve, snf_coinsurance_day_21_100, part_a_premium_full, part_a_premium_reduced, irmaa_threshold_single, irmaa_threshold_joint, part_d_deductible_max, part_d_oop_threshold, insulin_monthly_cap, appeal_aic_alj, appeal_aic_judicial, or_qmb_income_single/couple, or_slmb_income_single/couple, or_qi_income_single/couple, or_msp_asset_test, lis_income_single/couple, lis_resources_single/couple, lis_copay_generic, lis_copay_brand, lis_copay_full_medicaid_qmb, lis_benchmark_premium_or, shiba_phone';
