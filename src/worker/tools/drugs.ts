import { ftsQuery, placeholders, type ToolContext } from './context';
import { fullExtraHelpPremium } from './plans';
import { estimate, type Channel, type DrugInput, type InsulinCost, type TierCost } from './partd-calc';

interface DrugRow { rxcui: string; name: string; tty: string; brand: string | null; generic_rxcui: string | null; ingredients: string | null; dose_form: string | null }

export async function findDrug(ctx: ToolContext, args: { name: string; limit?: number | null }) {
  const q = ftsQuery(args.name.replace(/(\d)\s*(mg|mcg|ml)\b/gi, '$1 $2'), { prefix: true, maxTerms: 8 });
  if (!q) return { matches: [] };
  const rows = await ctx.env.DB.prepare(
    `SELECT d.* FROM drug_fts JOIN drug d ON d.rxcui = drug_fts.rxcui WHERE drug_fts MATCH ? ORDER BY bm25(drug_fts, 0, 3.0, 6.0, 4.0, 1.0), length(d.name) LIMIT ?`,
  ).bind(q, Math.min(args.limit ?? 10, 20)).all<DrugRow>();
  const generics = rows.results.filter((r) => r.generic_rxcui).map((r) => r.generic_rxcui!);
  const genericNames = new Map<string, string>();
  if (generics.length) {
    const g = await ctx.env.DB.prepare(`SELECT rxcui, name FROM drug WHERE rxcui IN (${placeholders(generics.length)})`).bind(...generics).all<{ rxcui: string; name: string }>();
    for (const r of g.results) genericNames.set(r.rxcui, r.name);
  }
  return {
    query: args.name,
    matches: rows.results.map((r) => ({
      rxcui: r.rxcui,
      name: r.name,
      kind: r.tty === 'SBD' || r.tty === 'BPCK' ? 'brand' : 'generic',
      brand: r.brand ?? undefined,
      generic_equivalent: r.generic_rxcui ? { rxcui: r.generic_rxcui, name: genericNames.get(r.generic_rxcui) } : undefined,
      form: r.dose_form ?? undefined,
    })),
    note: rows.results.length ? 'Confirm the exact strength and form with the person if more than one match is plausible.' : 'No match. Ask how it is spelled, or for the name on the bottle.',
    source: ctx.cite('rxnorm-prescribe'),
  };
}

interface PlanLite { plan_key: string; name: string; formulary_id: string | null; has_part_d: number; category: string; premium_part_c: number | null; premium_part_d_lis: number | null; premium_total: number | null; drug_deductible: number | null; drug_oop_threshold: number | null; source_id: string }
interface FormRow { formulary_id: string; rxcui: string; tier: number; quantity_limit: string | null; prior_auth: number; step_therapy: number; selected_drug: number }

async function loadPlans(ctx: ToolContext, year: number, keys: string[]): Promise<PlanLite[]> {
  if (!keys.length) return [];
  const rows = await ctx.env.DB.prepare(`SELECT plan_key, name, formulary_id, has_part_d, category, premium_part_c, premium_part_d_lis, premium_total, drug_deductible, drug_oop_threshold, source_id FROM plan WHERE year = ? AND plan_key IN (${placeholders(keys.length)})`)
    .bind(year, ...keys).all<PlanLite>();
  return rows.results;
}

async function loadDrugs(ctx: ToolContext, rxcuis: string[]): Promise<Map<string, DrugRow>> {
  if (!rxcuis.length) return new Map();
  const rows = await ctx.env.DB.prepare(`SELECT * FROM drug WHERE rxcui IN (${placeholders(rxcuis.length)})`).bind(...rxcuis).all<DrugRow>();
  return new Map(rows.results.map((r) => [r.rxcui, r]));
}

async function formularyEntries(ctx: ToolContext, year: number, formularies: string[], rxcuis: string[]): Promise<Map<string, FormRow>> {
  if (!formularies.length || !rxcuis.length) return new Map();
  const rows = await ctx.env.DB.prepare(
    `SELECT formulary_id, rxcui, tier, quantity_limit, prior_auth, step_therapy, selected_drug FROM formulary_drug WHERE year = ? AND formulary_id IN (${placeholders(formularies.length)}) AND rxcui IN (${placeholders(rxcuis.length)})`,
  ).bind(year, ...formularies, ...rxcuis).all<FormRow>();
  return new Map(rows.results.map((r) => [`${r.formulary_id}|${r.rxcui}`, r]));
}

async function extraCoverage(ctx: ToolContext, year: number, contractPlans: string[], rxcuis: string[]) {
  if (!contractPlans.length || !rxcuis.length) return new Map<string, { kind: string; tier: number | null; detail: string | null }[]>();
  const rows = await ctx.env.DB.prepare(
    `SELECT plan_key, rxcui, kind, tier, detail FROM plan_extra_drug WHERE year = ? AND plan_key IN (${placeholders(contractPlans.length)}) AND rxcui IN (${placeholders(rxcuis.length)})`,
  ).bind(year, ...contractPlans, ...rxcuis).all<{ plan_key: string; rxcui: string; kind: string; tier: number | null; detail: string | null }>();
  const m = new Map<string, { kind: string; tier: number | null; detail: string | null }[]>();
  for (const r of rows.results) {
    const k = `${r.plan_key}|${r.rxcui}`;
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return m;
}

function describe(f: FormRow | undefined) {
  if (!f) return null;
  return {
    tier: f.tier,
    prior_authorization: !!f.prior_auth,
    step_therapy: !!f.step_therapy,
    quantity_limit: f.quantity_limit ?? undefined,
    negotiated_price_drug: f.selected_drug ? true : undefined,
  };
}

/** Coverage for each drug in each plan; falls back to the generic equivalent when a brand isn't listed. */
async function coverageMatrix(ctx: ToolContext, year: number, plans: PlanLite[], rxcuis: string[]) {
  const drugs = await loadDrugs(ctx, rxcuis);
  const generic = [...drugs.values()].map((d) => d.generic_rxcui).filter((x): x is string => !!x);
  const all = [...new Set([...rxcuis, ...generic])];
  const formularies = [...new Set(plans.map((p) => p.formulary_id).filter((x): x is string => !!x))];
  const entries = await formularyEntries(ctx, year, formularies, all);
  const extras = await extraCoverage(ctx, year, [...new Set(plans.map((p) => p.plan_key.split('-').slice(0, 2).join('-')))], all);
  return { drugs, entries, extras };
}

export async function checkDrugCoverage(ctx: ToolContext, args: { plan_keys: string[]; rxcuis: string[]; year?: number | null }) {
  const year = args.year ?? ctx.defaultYear;
  const plans = await loadPlans(ctx, year, args.plan_keys.slice(0, 12));
  const rxcuis = [...new Set(args.rxcuis)].slice(0, 15);
  const { drugs, entries, extras } = await coverageMatrix(ctx, year, plans, rxcuis);
  const src = ctx.cite(await ctx.partdSourceId(year));
  return {
    year,
    plans: plans.map((p) => ({
      plan_key: p.plan_key,
      name: p.name,
      drugs: rxcuis.map((rx) => {
        const d = drugs.get(rx);
        if (!p.has_part_d || !p.formulary_id) return { rxcui: rx, name: d?.name, status: 'This plan has no Part D drug coverage' };
        const own = entries.get(`${p.formulary_id}|${rx}`);
        const gen = d?.generic_rxcui ? entries.get(`${p.formulary_id}|${d.generic_rxcui}`) : undefined;
        const extra = extras.get(`${p.plan_key.split('-').slice(0, 2).join('-')}|${rx}`) ?? [];
        const limited = extra.find((e) => e.kind === 'indication-limited');
        const excludedCovered = extra.find((e) => e.kind === 'excluded-covered');
        if (own) return { rxcui: rx, name: d?.name, status: 'On the drug list (formulary)', ...describe(own), covered_only_for: limited?.detail ?? undefined };
        if (excludedCovered) return { rxcui: rx, name: d?.name, status: 'Covered as an extra (supplemental) benefit', tier: excludedCovered.tier };
        if (gen) return { rxcui: rx, name: d?.name, status: 'Brand not on the drug list, but the generic version is', generic: { rxcui: d!.generic_rxcui, ...describe(gen) } };
        return { rxcui: rx, name: d?.name, status: 'Not on the drug list (formulary)', note: 'The person may ask the plan for an exception with their doctor\'s help; new members can usually get a temporary transition fill.' };
      }),
    })),
    source: src,
  };
}

const INSULIN = /\binsulin\b/i;

export async function estimateDrugCosts(ctx: ToolContext, args: {
  plan_keys: string[]; drugs: { rxcui: string; quantity: number; days_supply: number }[]; year?: number | null;
  pharmacy?: string | null; start_month?: number | null; extra_help?: string | null;
}) {
  const year = args.year ?? ctx.defaultYear;
  const plans = (await loadPlans(ctx, year, args.plan_keys.slice(0, 10))).filter((p) => p.has_part_d && p.formulary_id);
  if (!plans.length) return { error: 'None of these plans have Part D drug coverage in the data. Use plan keys from find_plans.' };
  const req = args.drugs.slice(0, 15).map((d) => ({ rxcui: String(d.rxcui), quantity: Math.max(1, Number(d.quantity) || 30), days: ([30, 60, 90].includes(Number(d.days_supply)) ? Number(d.days_supply) : 30) as 30 | 60 | 90 }));
  const rxcuis = [...new Set(req.map((d) => d.rxcui))];
  const { drugs, entries, extras } = await coverageMatrix(ctx, year, plans, rxcuis);
  const keys = plans.map((p) => p.plan_key);

  const tc = await ctx.env.DB.prepare(`SELECT plan_key, coverage_level, tier, days_supply, channel, cost_type, amount, min_amount, max_amount, deductible_applies FROM tier_cost WHERE year = ? AND plan_key IN (${placeholders(keys.length)})`)
    .bind(year, ...keys).all<{ plan_key: string; coverage_level: 0 | 1 | 3; tier: number; days_supply: number; channel: Channel; cost_type: 0 | 1 | 2; amount: number | null; min_amount: number | null; max_amount: number | null; deductible_applies: number }>();
  const ins = await ctx.env.DB.prepare(`SELECT plan_key, tier, days_supply, channel, copay, coinsurance FROM insulin_cost WHERE year = ? AND plan_key IN (${placeholders(keys.length)})`)
    .bind(year, ...keys).all<{ plan_key: string; tier: number; days_supply: number; channel: Channel; copay: number | null; coinsurance: number | null }>();

  // Prices: this year's plan-specific prices if loaded; otherwise the most recent year's plan prices; otherwise the statewide median.
  const allRx = [...new Set([...rxcuis, ...[...drugs.values()].map((d) => d.generic_rxcui).filter((x): x is string => !!x)])];
  const priceYears = await ctx.env.DB.prepare('SELECT MAX(price_year) AS y FROM drug_price WHERE price_year <= ?').bind(year).first<{ y: number | null }>();
  const py = priceYears?.y ?? null;
  const planPrices = py ? await ctx.env.DB.prepare(`SELECT plan_key, rxcui, days_supply, unit_cost FROM plan_drug_price WHERE price_year = ? AND plan_key IN (${placeholders(keys.length)}) AND rxcui IN (${placeholders(allRx.length)})`)
    .bind(py, ...keys, ...allRx).all<{ plan_key: string; rxcui: string; days_supply: number; unit_cost: number }>() : { results: [] };
  const medians = py ? await ctx.env.DB.prepare(`SELECT rxcui, days_supply, unit_cost_median, plans FROM drug_price WHERE price_year = ? AND rxcui IN (${placeholders(allRx.length)})`)
    .bind(py, ...allRx).all<{ rxcui: string; days_supply: number; unit_cost_median: number; plans: number }>() : { results: [] };
  const priceOf = (planKey: string, rx: string, days: number): { cost: number; basis: string } | null => {
    const own = planPrices.results.find((r) => r.plan_key === planKey && r.rxcui === rx && r.days_supply === days)
      ?? planPrices.results.find((r) => r.plan_key === planKey && r.rxcui === rx && r.days_supply === 30);
    if (own) return { cost: own.unit_cost, basis: py === year ? 'plan price' : `this plan's ${py} price` };
    const med = medians.results.find((r) => r.rxcui === rx && r.days_supply === days) ?? medians.results.find((r) => r.rxcui === rx && r.days_supply === 30);
    if (med) return { cost: med.unit_cost_median, basis: `typical ${py} price across Oregon plans` };
    return null;
  };

  const facts = await ctx.env.DB.prepare("SELECT key, value FROM fact WHERE key IN ('lis_copay_generic','lis_copay_brand','insulin_monthly_cap') AND year <= ? ORDER BY year DESC").bind(year).all<{ key: string; value: number }>();
  const fact = (k: string, d: number) => facts.results.find((f) => f.key === k)?.value ?? d;
  const channel: Channel = args.pharmacy === 'mail' ? 'mail_pref' : args.pharmacy === 'preferred' ? 'retail_pref' : 'retail_std';
  const startMonth = args.start_month ?? (year > ctx.currentYear ? 1 : Number(ctx.today.slice(5, 7)));
  const subsidy = args.extra_help === 'full' ? { full: true, genericCopay: fact('lis_copay_generic', 5.1), brandCopay: fact('lis_copay_brand', 12.65) } : undefined;

  const results = plans.map((p) => {
    const cp = p.plan_key.split('-').slice(0, 2).join('-');
    const bases = new Set<string>();
    const substitutions = new Map<string, string>();
    const inputs: DrugInput[] = req.map((d) => {
      const info = drugs.get(d.rxcui);
      let entryRx = d.rxcui;
      let f = entries.get(`${p.formulary_id}|${d.rxcui}`);
      if (!f && info?.generic_rxcui) { const g = entries.get(`${p.formulary_id}|${info.generic_rxcui}`); if (g) { f = g; entryRx = info.generic_rxcui; substitutions.set(d.rxcui, entryRx); } }
      const extra = extras.get(`${cp}|${d.rxcui}`)?.find((e) => e.kind === 'excluded-covered');
      const price = priceOf(p.plan_key, entryRx, d.days);
      if (price) bases.add(price.basis);
      const brand = info ? (info.tty === 'SBD' || info.tty === 'BPCK') && entryRx === d.rxcui : false;
      return {
        rxcui: d.rxcui, label: info?.name ?? d.rxcui, quantity: d.quantity, daysSupply: d.days,
        covered: !!f || !!extra, tier: f?.tier ?? extra?.tier ?? null, unitCost: price?.cost ?? null,
        isBrand: brand, isInsulin: INSULIN.test(info?.name ?? ''),
      };
    });
    const tiers: TierCost[] = tc.results.filter((r) => r.plan_key === p.plan_key).map((r) => ({
      coverageLevel: r.coverage_level, tier: r.tier, daysSupply: r.days_supply, channel: r.channel, costType: r.cost_type,
      amount: r.amount, min: r.min_amount, max: r.max_amount, deductibleApplies: !!r.deductible_applies,
    }));
    const insulin: InsulinCost[] = ins.results.filter((r) => r.plan_key === p.plan_key).map((r) => ({ tier: r.tier, daysSupply: r.days_supply, channel: r.channel, copay: r.copay, coinsurance: r.coinsurance }));
    const premium = subsidy ? fullExtraHelpPremium(p) : p.premium_total;
    const e = estimate({ deductible: p.drug_deductible ?? 0, oopThreshold: p.drug_oop_threshold ?? 2400, tierCosts: tiers, insulinCosts: insulin, monthlyPremium: premium ?? 0 },
      inputs, { startMonth, channel, subsidy, insulinMonthlyCap: fact('insulin_monthly_cap', 35) });
    const priced = e.drugs.every((d) => d.priced);
    return {
      plan_key: p.plan_key,
      name: p.name,
      monthly_premium: premium,
      estimated_drug_costs: priced ? e.drugOutOfPocket : null,
      estimated_premiums: premium == null ? null : e.premiums,
      estimated_total: priced && premium != null ? e.total : null,
      months_estimated: e.months,
      reaches_yearly_cap_in_month: priced ? e.reachedCapInMonth ?? undefined : undefined,
      first_month_drug_cost: priced ? e.monthly[0] : null,
      per_drug: e.drugs.map((d) => ({
        name: d.label, you_pay: d.priced ? d.yearlyCost : null, fills: d.priced ? d.fills : undefined,
        covered: d.covered, price_known: d.priced, first_fill: d.firstFillCost ?? undefined,
        estimated_as_generic_rxcui: substitutions.get(d.rxcui),
        note: substitutions.has(d.rxcui) ? 'Estimate is for the formulary generic. Confirm this is the product the person will fill before comparing costs.' : undefined,
      })),
      not_covered_cost: e.notCoveredCost || undefined,
      price_basis: [...bases],
      assumptions: e.assumptions.length ? e.assumptions : undefined,
    };
  }).sort((a, b) => (a.estimated_total ?? Infinity) - (b.estimated_total ?? Infinity));

  const unpriced = req.filter((d) => results.every((r) => r.per_drug.find((x) => x.name === (drugs.get(d.rxcui)?.name ?? d.rxcui))?.price_known === false)).map((d) => drugs.get(d.rxcui)?.name ?? d.rxcui);
  return {
    year,
    pharmacy: channel === 'mail_pref' ? 'mail order' : channel === 'retail_pref' ? 'preferred retail pharmacy' : 'standard retail pharmacy',
    starting_month: startMonth,
    extra_help: subsidy ? 'full Extra Help assumed' : 'no Extra Help assumed',
    results,
    unpriced_drugs: unpriced.length ? unpriced : undefined,
    important: [
      'These are estimates, not quotes. Actual prices change during the year and differ by pharmacy.',
      py !== year && py ? `Drug prices for ${year} are not published yet; prices are estimated from ${py} data.` : undefined,
      'Medicare Plan Finder (medicare.gov/plan-compare) shows each plan\'s current prices.',
    ].filter(Boolean),
    sources: { plans: ctx.cite(plans[0]!.source_id), formulary_and_costs: ctx.cite(await ctx.partdSourceId(year)), prices: py ? ctx.cite(`cms-partd-spuf-${py}`) : undefined },
  };
}
