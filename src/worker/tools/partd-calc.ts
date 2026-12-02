// Deterministic Part D out-of-pocket estimator (2025+ benefit design: deductible, initial coverage,
// catastrophic phase at the yearly out-of-pocket threshold; no coverage gap).
// Pure functions — no database access — so they can be unit tested. See test/partd-calc.test.ts.

export type Channel = 'retail_pref' | 'retail_std' | 'mail_pref' | 'mail_std';

export interface TierCost {
  coverageLevel: 0 | 1 | 3;   // 0 deductible phase, 1 initial coverage, 3 catastrophic
  tier: number;
  daysSupply: number;         // 30 | 60 | 90 | 0
  channel: Channel;
  costType: 0 | 1 | 2;        // 0 not offered, 1 copay, 2 coinsurance (fraction, e.g. 0.25)
  amount: number | null;
  min: number | null;
  max: number | null;
  deductibleApplies: boolean;
}

export interface InsulinCost { tier: number; daysSupply: number; channel: Channel; copay: number | null; coinsurance: number | null }

export interface DrugInput {
  rxcui: string;
  label: string;
  quantity: number;           // units per fill
  daysSupply: 30 | 60 | 90;
  covered: boolean;           // on formulary (or covered as supplemental benefit)
  tier: number | null;
  unitCost: number | null;    // estimated price per unit
  isBrand: boolean;
  isInsulin: boolean;
}

export interface PlanInput {
  deductible: number;
  oopThreshold: number;
  tierCosts: TierCost[];
  insulinCosts: InsulinCost[];
  monthlyPremium: number;
}

export interface Subsidy {
  /** Full Extra Help: $0 deductible and fixed low copays (capped at the plan's own cost sharing). */
  full: boolean;
  genericCopay: number;
  brandCopay: number;
}

export interface DrugResult {
  rxcui: string;
  label: string;
  yearlyCost: number;         // what the person pays for this drug for the months simulated
  fullPrice: number;          // total drug price over the period (plan + person)
  fills: number;
  covered: boolean;
  priced: boolean;
  firstFillCost: number | null;
}

export interface Estimate {
  months: number;
  drugOutOfPocket: number;
  premiums: number;
  total: number;
  reachedCapInMonth: number | null;    // 1-12, calendar month
  deductibleMetInMonth: number | null;
  monthly: number[];                   // out-of-pocket per simulated month
  drugs: DrugResult[];
  notCoveredCost: number;              // full price of drugs the plan doesn't cover (not counted toward the cap)
  assumptions: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Find the cost-sharing row for a fill, falling back from preferred to standard and from 90/60 to 30 days. */
export function findTierCost(rows: TierCost[], level: 0 | 1 | 3, tier: number, days: number, channel: Channel): { row: TierCost; scale: number } | null {
  const order: Channel[] = channel === 'mail_pref' ? ['mail_pref', 'mail_std', 'retail_pref', 'retail_std']
    : channel === 'mail_std' ? ['mail_std', 'retail_std']
    : channel === 'retail_pref' ? ['retail_pref', 'retail_std'] : ['retail_std'];
  for (const ch of order) {
    const exact = rows.find((r) => r.coverageLevel === level && r.tier === tier && r.daysSupply === days && r.channel === ch && r.costType !== 0);
    if (exact) return { row: exact, scale: 1 };
    // A 90-day fill priced as three 30-day fills when the plan has no 90-day row.
    if (days > 30) {
      const base = rows.find((r) => r.coverageLevel === level && r.tier === tier && r.daysSupply === 30 && r.channel === ch && r.costType !== 0);
      if (base) return { row: base, scale: days / 30 };
    }
  }
  return null;
}

/** Cost sharing for one fill in the initial coverage phase. */
export function shareForFill(price: number, row: TierCost, scale: number): number {
  if (row.costType === 1) return Math.min(price, (row.amount ?? 0) * scale);
  let pay = price * (row.amount ?? 0);
  if (row.min != null && row.min > 0) pay = Math.max(pay, row.min * scale);
  if (row.max != null && row.max > 0) pay = Math.min(pay, row.max * scale);
  return Math.min(price, pay);
}

function insulinShare(price: number, ins: InsulinCost[], tier: number | null, days: number, channel: Channel): number | null {
  const pick = (ch: Channel) => ins.find((r) => (r.tier === tier || r.tier === 0) && r.daysSupply === days && r.channel === ch)
    ?? ins.find((r) => (r.tier === tier || r.tier === 0) && r.daysSupply === 30 && r.channel === ch);
  const row = pick(channel) ?? pick('retail_std');
  if (!row) return null;
  const scale = row.daysSupply === days ? 1 : days / 30;
  if (row.copay != null) return Math.min(price, row.copay * scale);
  if (row.coinsurance != null) return Math.min(price, price * row.coinsurance);
  return null;
}

/**
 * Simulate the person's costs from `startMonth` (1-12) through December.
 * Fills: a 30-day supply every month; a 60-day every 2 months; a 90-day every 3 months, starting in startMonth.
 */
export function estimate(plan: PlanInput, drugs: DrugInput[], opts: { startMonth: number; channel: Channel; subsidy?: Subsidy; insulinMonthlyCap?: number }): Estimate {
  const start = Math.min(12, Math.max(1, Math.round(opts.startMonth)));
  const months = 13 - start;
  const subsidy = opts.subsidy?.full ? opts.subsidy : undefined;
  const deductible = subsidy ? 0 : plan.deductible;
  const insulinCap = opts.insulinMonthlyCap ?? 35;
  let dedPaid = 0;
  let troop = 0;
  let reachedCap: number | null = null;
  let dedMet: number | null = deductible === 0 ? start : null;
  let notCoveredCost = 0;
  const monthly: number[] = [];
  const results: DrugResult[] = drugs.map((d) => ({ rxcui: d.rxcui, label: d.label, yearlyCost: 0, fullPrice: 0, fills: 0, covered: d.covered, priced: d.unitCost != null, firstFillCost: null }));
  const assumptions: string[] = [];

  for (let m = start; m <= 12; m++) {
    let monthPay = 0;
    drugs.forEach((d, i) => {
      const r = results[i]!;
      const interval = d.daysSupply / 30;
      if ((m - start) % interval !== 0) return;
      if (d.unitCost == null) return;
      const price = round2(d.unitCost * d.quantity);
      r.fills += 1;
      r.fullPrice += price;
      if (!d.covered || d.tier == null) {
        notCoveredCost += price;
        r.yearlyCost += price;
        monthPay += price;
        if (r.firstFillCost == null) r.firstFillCost = price;
        return;
      }
      let pay: number;
      if (troop >= plan.oopThreshold) {
        pay = 0;
      } else if (subsidy) {
        const ic = findTierCost(plan.tierCosts, 1, d.tier, d.daysSupply, opts.channel);
        const planShare = ic ? shareForFill(price, ic.row, ic.scale) : price;
        const lis = d.isBrand ? subsidy.brandCopay : subsidy.genericCopay;
        pay = Math.min(planShare, lis, price);
      } else if (d.isInsulin) {
        const s = insulinShare(price, plan.insulinCosts, d.tier, d.daysSupply, opts.channel);
        pay = Math.min(s ?? price, insulinCap * interval, price);
      } else {
        const ic = findTierCost(plan.tierCosts, 1, d.tier, d.daysSupply, opts.channel);
        const dedApplies = ic ? ic.row.deductibleApplies : true;
        const dedLeft = dedApplies ? Math.max(0, deductible - dedPaid) : 0;
        if (dedLeft > 0) {
          const inDed = Math.min(price, dedLeft);
          dedPaid += inDed;
          const rest = price - inDed;
          // The part of the claim above the deductible gets normal cost sharing (never more than that part).
          const restShare = rest > 0 && ic ? shareForFill(rest, ic.row, ic.scale) : 0;
          pay = inDed + restShare;
          if (dedPaid >= deductible && dedMet == null) dedMet = m;
        } else {
          pay = ic ? shareForFill(price, ic.row, ic.scale) : price;
          if (!ic) assumptions.push(`No cost-sharing data for tier ${d.tier}; assumed full price for ${d.label}.`);
        }
      }
      pay = Math.min(pay, Math.max(0, plan.oopThreshold - troop));
      pay = round2(pay);
      troop = round2(troop + pay);
      if (reachedCap == null && troop >= plan.oopThreshold) reachedCap = m;
      r.yearlyCost = round2(r.yearlyCost + pay);
      if (r.firstFillCost == null) r.firstFillCost = pay;
      monthPay += pay;
    });
    monthly.push(round2(monthPay));
  }
  const drugOOP = round2(monthly.reduce((a, b) => a + b, 0));
  const premiums = round2(plan.monthlyPremium * months);
  return {
    months, drugOutOfPocket: drugOOP, premiums, total: round2(drugOOP + premiums), reachedCapInMonth: reachedCap,
    deductibleMetInMonth: dedMet, monthly, drugs: results.map((r) => ({ ...r, fullPrice: round2(r.fullPrice) })),
    notCoveredCost: round2(notCoveredCost), assumptions: [...new Set(assumptions)],
  };
}
