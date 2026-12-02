// Pharmacies, providers, and the assistance screen.

import { ftsQuery, placeholders, type ToolContext } from './context';

export async function findPharmacies(ctx: ToolContext, args: { zip: string; plan_key?: string | null; year?: number | null; name?: string | null; limit?: number | null }) {
  const year = args.year ?? ctx.defaultYear;
  const zip = (args.zip ?? '').replace(/\D/g, '').slice(0, 5);
  const limit = Math.min(args.limit ?? 12, 25);
  // Nearby = same ZIP, then ZIPs in the same county, then same 3-digit ZIP area. (No street-level distances.)
  const counties = await ctx.env.DB.prepare('SELECT county_fips FROM zip_county WHERE zip = ?').bind(zip).all<{ county_fips: string }>();
  const countyZips = counties.results.length
    ? (await ctx.env.DB.prepare(`SELECT DISTINCT zip FROM zip_county WHERE county_fips IN (${placeholders(counties.results.length)})`).bind(...counties.results.map((c) => c.county_fips)).all<{ zip: string }>()).results.map((r) => r.zip)
    : [];
  const nameFilter = args.name ? 'AND ph.name LIKE ?' : '';
  const nameBind = args.name ? [`%${args.name}%`] : [];
  const zips = [...new Set([zip, ...countyZips])].slice(0, 120);
  const rows = await ctx.env.DB.prepare(
    `SELECT ph.npi, ph.name, ph.address, ph.city, ph.zip, ph.phone,
            ${args.plan_key ? 'pp.retail AS in_network, pp.preferred_retail AS preferred' : 'NULL AS in_network, NULL AS preferred'}
       FROM pharmacy ph ${args.plan_key ? 'LEFT JOIN plan_pharmacy pp ON pp.npi = ph.npi AND pp.year = ? AND pp.plan_key = ?' : ''}
      WHERE (ph.zip IN (${placeholders(zips.length)}) OR ph.zip LIKE ?) ${nameFilter}
      ORDER BY CASE WHEN ph.zip = ? THEN 0 WHEN ph.zip IN (${placeholders(zips.length)}) THEN 1 ELSE 2 END, ph.name
      LIMIT ?`,
  ).bind(...(args.plan_key ? [year, args.plan_key] : []), ...zips, `${zip.slice(0, 3)}%`, ...nameBind, zip, ...zips, limit)
    .all<{ npi: string; name: string; address: string; city: string; zip: string; phone: string; in_network: number | null; preferred: number | null }>();
  return {
    zip,
    plan_key: args.plan_key ?? undefined,
    pharmacies: rows.results.map((r) => ({
      npi: r.npi, name: r.name, address: `${r.address}, ${r.city} ${r.zip}`, phone: r.phone,
      network: args.plan_key ? (r.in_network ? (r.preferred ? 'in network (preferred)' : 'in network (standard)') : 'not in this plan\'s network') : undefined,
    })),
    note: 'Pharmacies are listed by ZIP area, not by driving distance. Network status comes from the CMS Part D files and can change; the plan or pharmacy can confirm.',
    sources: { names: ctx.cite('nppes'), networks: args.plan_key ? ctx.cite(await ctx.partdSourceId(year)) : undefined },
  };
}

export async function findProviders(ctx: ToolContext, args: { name: string; city?: string | null; specialty?: string | null; limit?: number | null }) {
  const q = ftsQuery([args.name, args.specialty ?? ''].join(' '), { prefix: true, maxTerms: 6 });
  if (!q) return { providers: [] };
  const cityFilter = args.city ? 'AND p.city LIKE ?' : '';
  const rows = await ctx.env.DB.prepare(
    `SELECT p.* FROM provider_fts JOIN provider p ON p.npi = provider_fts.npi WHERE provider_fts MATCH ? ${cityFilter} ORDER BY bm25(provider_fts, 0, 4.0, 1.5, 1.0) LIMIT ?`,
  ).bind(q, ...(args.city ? [`%${args.city}%`] : []), Math.min(args.limit ?? 8, 15))
    .all<{ npi: string; kind: number; name: string; credential: string | null; specialty: string | null; address: string; city: string; zip: string; phone: string }>();
  return {
    providers: rows.results.map((r) => ({
      npi: r.npi, name: r.name + (r.credential ? `, ${r.credential}` : ''), type: r.kind === 1 ? 'individual clinician' : 'organization/facility',
      specialty: r.specialty ?? undefined, address: `${r.address}, ${r.city} ${r.zip}`, phone: r.phone,
    })),
    network_status: 'Not checked yet. For specific Medicare Advantage plans, use check_provider_network with this NPI. Either way, the person should confirm with the plan and the provider\'s office.',
    source: ctx.cite('nppes'),
  };
}

function lisResult(incomeOk: boolean | null, resOk: boolean | null): string {
  if (incomeOk === false || resOk === false) return 'appears above a limit (some income and resources are not counted, so applying may still be worthwhile)';
  if (incomeOk === null) return 'need income to screen';
  return resOk === null ? 'may qualify on income; resources not checked' : 'may qualify';
}

export async function screenAssistance(ctx: ToolContext, args: { monthly_income?: number | null; household_size?: number | null; resources?: number | null; has_medicaid_or_ohp?: boolean | null; has_ssi?: boolean | null }) {
  const year = ctx.currentYear;
  const rows = await ctx.env.DB.prepare('SELECT key, value, text, year, source_id, note FROM fact WHERE year <= ? ORDER BY year DESC').bind(year + 1).all<{ key: string; value: number | null; text: string | null; year: number; source_id: string; note: string | null }>();
  const f = new Map<string, (typeof rows.results)[number]>();
  for (const r of rows.results) if (!f.has(r.key)) f.set(r.key, r);
  const couple = (args.household_size ?? 1) >= 2;
  const v = (k: string) => f.get(`${k}_${couple ? 'couple' : 'single'}`);
  const income = args.monthly_income;
  const programs: Record<string, unknown>[] = [];
  const check = (name: string, key: string, also?: string) => {
    const lim = v(key);
    if (!lim?.value) return;
    programs.push({
      program: name,
      monthly_income_limit: lim.value,
      limit_year: lim.year,
      result: income == null ? 'need income to screen' : income <= lim.value ? 'may qualify' : 'income appears above the limit',
      also,
      source: ctx.cite(lim.source_id),
    });
  };
  check('QMB (Qualified Medicare Beneficiary) — Oregon Medicare Savings Program; pays Part A/B premiums and Medicare cost sharing', 'or_qmb_income', 'Oregon has no asset test for Medicare Savings Programs.');
  check('SMB/SLMB (Specified Low-Income Medicare Beneficiary) — pays the Part B premium', 'or_slmb_income');
  check('QI/SMF (Qualifying Individual) — pays the Part B premium', 'or_qi_income');
  const lis = v('lis_income');
  const lisRes = v('lis_resources');
  if (lis?.value) {
    const incomeOk = income == null ? null : income < lis.value;
    const resOk = args.resources == null || !lisRes?.value ? null : args.resources <= lisRes.value;
    programs.push({
      program: 'Extra Help (Low Income Subsidy) — help with Part D drug costs',
      monthly_income_limit: lis.value, resource_limit: lisRes?.value, limit_year: lis.year,
      result: lisResult(incomeOk, resOk),
      source: ctx.cite(lis.source_id),
    });
  }
  const automatic = args.has_medicaid_or_ohp || args.has_ssi
    ? 'People with OHP/Medicaid or SSI, or in a Medicare Savings Program, get Extra Help automatically.'
    : undefined;
  return {
    household: couple ? 'couple' : 'single',
    monthly_income: income ?? undefined,
    programs,
    automatic,
    caution: 'This is a rough screen, not a decision. The agencies count income and resources with specific rules and exclusions. Encourage applying if close.',
    apply: {
      msp_and_ohp: 'Oregon Department of Human Services — local Aging and People with Disabilities (APD) or Area Agency on Aging office, or ONE.Oregon.gov. SHIBA (1-800-722-4134) can help.',
      extra_help: 'Social Security: ssa.gov/extrahelp or 1-800-772-1213 (TTY 1-800-325-0778).',
    },
  };
}
