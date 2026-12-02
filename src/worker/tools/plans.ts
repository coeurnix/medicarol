import { placeholders, type ToolContext } from './context';

export async function lookupLocation(ctx: ToolContext, args: { zip: string }) {
  const zip = (args.zip ?? '').replace(/\D/g, '').slice(0, 5);
  if (zip.length !== 5) return { error: 'Please provide a 5-digit ZIP code.' };
  const rows = await ctx.env.DB.prepare(
    'SELECT z.county_fips AS fips, c.name, z.share FROM zip_county z JOIN county c ON c.fips = z.county_fips WHERE z.zip = ? ORDER BY z.share DESC',
  ).bind(zip).all<{ fips: string; name: string; share: number }>();
  if (!rows.results.length) {
    return { zip, counties: [], note: 'This ZIP code is not in Oregon (or is a P.O. box ZIP without a mapped area). MediCarol covers Oregon. Ask which Oregon county they live in, or explain that plan data outside Oregon is not available here.' };
  }
  return {
    zip,
    counties: rows.results.map((r) => ({ county_fips: r.fips, county: `${r.name} County`, share_of_zip_area: Math.round(r.share * 100) / 100 })),
    note: rows.results.length > 1 ? 'This ZIP code crosses county lines. Ask which county they live in if it matters (plans differ by county).' : undefined,
    source: ctx.cite('census-zcta-county-2020'),
  };
}

interface PlanRow {
  plan_key: string; name: string; org_name: string; category: string; plan_type: string; snp_type: string | null; snp_detail: string | null;
  has_part_d: number; premium_total: number | null; premium_part_c: number | null; premium_part_d: number | null; premium_part_d_lis: number | null;
  lis_benchmark: number | null; drug_deductible: number | null; moop_in: number | null; moop_combined: number | null; star_overall: number | null;
  star_part_d: number | null; dsnp_zero_cost_share: number | null; sanctioned: number; enrollment_limited: number; source_id: string; year: number;
}

/** CMS lists the low-income Part D premium separately from the medical premium on MA-PD plans. */
export function fullExtraHelpPremium(plan: Pick<PlanRow, 'category' | 'premium_part_c' | 'premium_part_d_lis'>): number | null {
  const medical = plan.category === 'PDP' ? 0 : plan.premium_part_c;
  if (medical == null || plan.premium_part_d_lis == null) return null;
  return Math.round((medical + plan.premium_part_d_lis) * 100) / 100;
}

const KEY_ITEMS = ['pcp', 'specialist', 'er', 'urgent_care', 'inpatient', 'dental', 'vision_eyewear', 'hearing_aids', 'otc'];

export async function findPlans(ctx: ToolContext, args: {
  county_fips: string; year?: number | null; kinds?: string[] | null; include_snp?: string[] | null; snp_only?: boolean | null;
  plan_types?: string[] | null; max_monthly_premium?: number | null; organization?: string | null; sort?: string | null; limit?: number | null;
}) {
  const year = args.year ?? ctx.defaultYear;
  const kinds = args.kinds?.length ? args.kinds : ['MA', 'MAPD', 'PDP'];
  const where = ['p.year = ?', 'pc.county_fips = ?', `p.category IN (${placeholders(kinds.length)})`];
  const binds: (string | number)[] = [year, args.county_fips, ...kinds];
  const snp = args.include_snp ?? [];
  if (snp.length) {
    const requested = `p.snp_type IN (${placeholders(snp.length)})`;
    where.push(args.snp_only ? requested : `(p.snp_type IS NULL OR ${requested})`);
    binds.push(...snp);
  } else {
    where.push(args.snp_only ? 'p.snp_type IS NOT NULL' : 'p.snp_type IS NULL');
  }
  if (args.max_monthly_premium != null) { where.push('COALESCE(p.premium_total, 0) <= ?'); binds.push(args.max_monthly_premium); }
  if (args.organization) { where.push('(p.org_name LIKE ? OR p.parent_org LIKE ? OR p.name LIKE ?)'); const o = `%${args.organization}%`; binds.push(o, o, o); }
  if (args.plan_types?.length) {
    where.push(`(${args.plan_types.map(() => 'p.plan_type LIKE ?').join(' OR ')})`);
    binds.push(...args.plan_types.map((t) => `%${t}%`));
  }
  const order = args.sort === 'moop' ? 'COALESCE(p.moop_in, 99999), p.premium_total' : args.sort === 'stars' ? 'COALESCE(p.star_overall, p.star_part_d, 0) DESC, p.premium_total'
    : 'COALESCE(p.premium_total, 0), COALESCE(p.moop_in, 99999)';
  const limit = Math.max(1, Math.min(args.limit ?? 25, 60));
  const rows = await ctx.env.DB.prepare(
    `SELECT p.*, COUNT(*) OVER () AS matched FROM plan p JOIN plan_county pc ON pc.year = p.year AND pc.plan_key = p.plan_key WHERE ${where.join(' AND ')} ORDER BY ${order}, p.plan_key LIMIT ?`,
  ).bind(...binds, limit).all<PlanRow & { matched: number }>();
  const total = await ctx.env.DB.prepare(
    `SELECT p.category, COUNT(*) AS n FROM plan p JOIN plan_county pc ON pc.year = p.year AND pc.plan_key = p.plan_key WHERE p.year = ? AND pc.county_fips = ? GROUP BY p.category`,
  ).bind(year, args.county_fips).all<{ category: string; n: number }>();
  const keys = rows.results.map((r) => r.plan_key);
  const benefits = new Map<string, Record<string, string>>();
  if (keys.length) {
    const b = await ctx.env.DB.prepare(
      `SELECT plan_key, item, summary FROM plan_benefit WHERE year = ? AND plan_key IN (${placeholders(keys.length)}) AND item IN (${placeholders(KEY_ITEMS.length)})`,
    ).bind(year, ...keys, ...KEY_ITEMS).all<{ plan_key: string; item: string; summary: string }>();
    for (const r of b.results) {
      const m = benefits.get(r.plan_key) ?? {};
      m[r.item] = r.summary.replace(/ \(up to (\$[\d,]+) per year or benefit period; see details\)/, ' (up to $1)').replace('; see plan details for limits', '');
      benefits.set(r.plan_key, m);
    }
  }
  // Always cite the landscape file, so "there are no such plans here" is sourced too.
  const src = ctx.cite(rows.results[0]?.source_id ?? `cms-landscape-${year}`);
  const pbp = rows.results.length ? ctx.cite(`cms-pbp-${year}`) : undefined;
  return {
    year,
    county_fips: args.county_fips,
    plans_in_county_by_type: Object.fromEntries(total.results.map((r) => [r.category, r.n])),
    matching_plans: rows.results[0]?.matched ?? 0,
    shown: rows.results.length,
    plans: rows.results.map((p) => ({
      plan_key: p.plan_key,
      name: p.name,
      company: p.org_name,
      kind: p.category === 'PDP' ? 'Stand-alone drug plan (PDP)' : p.category === 'MAPD' ? 'Medicare Advantage with drug coverage' : 'Medicare Advantage without drug coverage',
      plan_type: p.plan_type,
      special_needs: p.snp_type ? `${p.snp_type}${p.snp_detail ? ` (${p.snp_detail})` : ''}` : undefined,
      monthly_premium: p.premium_total,
      premium_with_full_extra_help: p.has_part_d ? fullExtraHelpPremium(p) : undefined,
      drug_deductible: p.has_part_d ? p.drug_deductible : undefined,
      max_out_of_pocket_in_network: p.moop_in ?? undefined,
      max_out_of_pocket_combined: p.moop_combined ?? undefined,
      star_rating: p.star_overall ?? p.star_part_d ?? 'not rated',
      key_benefits: p.category === 'PDP' ? undefined : benefits.get(p.plan_key),
      warnings: [p.sanctioned ? 'Plan is under CMS sanction (may not be able to enroll new members)' : null, p.enrollment_limited ? 'Plan has an enrollment limit' : null].filter(Boolean),
    })),
    note: 'Premiums are monthly and do not include the Part B premium, which most people still pay. Use get_plan_details for full benefits and contacts; check drugs with check_drug_coverage/estimate_drug_costs.',
    sources: { plan_data: src, benefits: pbp },
  };
}

const CATEGORIES = ['plan_costs', 'plan_contacts', 'doctor_visits', 'emergency_urgent', 'inpatient_hospital', 'inpatient_psychiatric', 'skilled_nursing',
  'outpatient_hospital_surgery', 'tests_lab_imaging', 'ambulance_transportation', 'equipment_supplies', 'dialysis', 'home_health', 'rehabilitation',
  'partial_hospitalization', 'preventive_wellness', 'part_b_drugs', 'dental', 'vision', 'hearing', 'other_extras', 'chronic_illness_extras',
  'out_of_network', 'point_of_service'];

export async function getPlanDetails(ctx: ToolContext, args: { plan_key: string; year?: number | null; categories?: string[] | null }) {
  const year = args.year ?? ctx.defaultYear;
  const plan = await ctx.env.DB.prepare('SELECT * FROM plan WHERE year = ? AND plan_key = ?').bind(year, args.plan_key)
    .first<PlanRow & { phone: string | null; tty: string | null; website: string | null; provider_directory: string | null; formulary_url: string | null; pharmacy_directory: string | null; parent_org: string | null; drug_oop_threshold: number | null; star_part_c: number | null; drug_benefit_type: string | null }>();
  if (!plan) return { error: `No plan ${args.plan_key} for ${year} in Oregon data. Plan keys look like H1234-001-0.` };
  const items = await ctx.env.DB.prepare('SELECT item, summary FROM plan_benefit WHERE year = ? AND plan_key = ?').bind(year, args.plan_key).all<{ item: string; summary: string }>();
  const cats = (args.categories?.length ? args.categories : []).filter((c) => CATEGORIES.includes(c)).slice(0, 4);
  const texts = cats.length ? await ctx.env.DB.prepare(`SELECT category, text FROM plan_benefit_text WHERE year = ? AND plan_key = ? AND category IN (${placeholders(cats.length)})`)
    .bind(year, args.plan_key, ...cats).all<{ category: string; text: string }>() : { results: [] };
  const counties = await ctx.env.DB.prepare('SELECT c.name FROM plan_county pc JOIN county c ON c.fips = pc.county_fips WHERE pc.year = ? AND pc.plan_key = ? ORDER BY c.name')
    .bind(year, args.plan_key).all<{ name: string }>();
  return {
    year,
    plan_key: plan.plan_key,
    name: plan.name,
    company: plan.org_name,
    parent_company: plan.parent_org,
    plan_type: plan.plan_type,
    kind: plan.category,
    special_needs: plan.snp_type ? `${plan.snp_type}${plan.snp_detail ? ` (${plan.snp_detail})` : ''}` : undefined,
    monthly_premium: plan.premium_total,
    premium_with_full_extra_help: plan.has_part_d ? fullExtraHelpPremium(plan) : undefined,
    premium_parts: { part_c: plan.premium_part_c, part_d: plan.premium_part_d, part_d_with_full_extra_help: plan.premium_part_d_lis },
    drug_coverage: plan.has_part_d ? { deductible: plan.drug_deductible, yearly_out_of_pocket_cap: plan.drug_oop_threshold, benefit_type: plan.drug_benefit_type } : 'No Part D drug coverage',
    max_out_of_pocket: { in_network: plan.moop_in, combined_in_and_out_of_network: plan.moop_combined },
    star_ratings: { overall: plan.star_overall, health_services: plan.star_part_c, drug_services: plan.star_part_d },
    counties_served: counties.results.map((c) => c.name),
    benefits_summary: Object.fromEntries(items.results.map((r) => [r.item, r.summary])),
    benefit_details: texts.results.length ? Object.fromEntries(texts.results.map((t) => [t.category, t.text.length > 5000 ? `${t.text.slice(0, 5000)}\n…(truncated)` : t.text])) : undefined,
    available_detail_categories: cats.length ? undefined : CATEGORIES,
    contacts: {
      phone_for_people_considering_the_plan: plan.phone, tty: plan.tty, website: plan.website,
      provider_directory: plan.provider_directory, drug_list: plan.formulary_url, pharmacy_directory: plan.pharmacy_directory,
    },
    sources: { plan_data: ctx.cite(plan.source_id), benefits: ctx.cite(`cms-pbp-${year}`) },
    note: 'Benefit details come from the plan benefit package filed with CMS. The plan\'s Evidence of Coverage is the official description.',
  };
}
