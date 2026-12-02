import { describe, expect, it } from 'vitest';
import { estimate, findTierCost, shareForFill, type PlanInput, type TierCost } from '../src/worker/tools/partd-calc';

const row = (tier: number, costType: 1 | 2, amount: number, opts: Partial<TierCost> = {}): TierCost => ({
  coverageLevel: 1, tier, daysSupply: 30, channel: 'retail_std', costType, amount, min: null, max: null, deductibleApplies: tier >= 3, ...opts,
});

const plan: PlanInput = {
  deductible: 700,
  oopThreshold: 2400,
  monthlyPremium: 20,
  tierCosts: [row(1, 1, 0), row(2, 1, 10), row(3, 2, 0.25), row(4, 2, 0.4), row(5, 2, 0.25, { deductibleApplies: true })],
  insulinCosts: [{ tier: 3, daysSupply: 30, channel: 'retail_std', copay: 35, coinsurance: null }],
};

describe('cost sharing', () => {
  it('applies copays but never more than the drug price', () => {
    expect(shareForFill(5, row(2, 1, 10), 1)).toBe(5);
    expect(shareForFill(50, row(2, 1, 10), 1)).toBe(10);
  });
  it('applies coinsurance with min and max', () => {
    expect(shareForFill(100, row(3, 2, 0.25), 1)).toBe(25);
    expect(shareForFill(100, row(3, 2, 0.25, { max: 20 }), 1)).toBe(20);
    expect(shareForFill(20, row(3, 2, 0.25, { min: 10 }), 1)).toBe(10);
  });
  it('falls back from 90-day to three 30-day fills', () => {
    const r = findTierCost(plan.tierCosts, 1, 2, 90, 'retail_std');
    expect(r?.scale).toBe(3);
    expect(shareForFill(60, r!.row, r!.scale)).toBe(30);
  });
});

describe('yearly estimate', () => {
  it('generic on a no-deductible tier costs only copays', () => {
    const e = estimate(plan, [{ rxcui: '1', label: 'generic', quantity: 30, daysSupply: 30, covered: true, tier: 2, unitCost: 0.5, isBrand: false, isInsulin: false }], { startMonth: 1, channel: 'retail_std' });
    expect(e.drugOutOfPocket).toBe(120);
    expect(e.premiums).toBe(240);
    expect(e.total).toBe(360);
    expect(e.reachedCapInMonth).toBeNull();
  });

  it('expensive brand drug: deductible first, then coinsurance, then the yearly cap', () => {
    const e = estimate(plan, [{ rxcui: '2', label: 'brand', quantity: 30, daysSupply: 30, covered: true, tier: 5, unitCost: 100, isBrand: true, isInsulin: false }], { startMonth: 1, channel: 'retail_std' });
    // Month 1: $3,000 drug: $700 deductible + 25% of $2,300 = $575 -> $1,275. Month 2: 25% of $3,000 = $750 -> $2,025. Month 3: capped at $375.
    expect(e.monthly.slice(0, 4)).toEqual([1275, 750, 375, 0]);
    expect(e.drugOutOfPocket).toBe(2400);
    expect(e.reachedCapInMonth).toBe(3);
    expect(e.deductibleMetInMonth).toBe(1);
  });

  it('insulin is capped per month', () => {
    const e = estimate(plan, [{ rxcui: '3', label: 'insulin', quantity: 10, daysSupply: 30, covered: true, tier: 3, unitCost: 40, isBrand: true, isInsulin: true }], { startMonth: 1, channel: 'retail_std' });
    expect(e.monthly[0]).toBe(35);
    expect(e.drugOutOfPocket).toBe(420);
  });

  it('full Extra Help uses the lower of the subsidy copay and the plan share, with no deductible', () => {
    const e = estimate(plan, [{ rxcui: '2', label: 'brand', quantity: 30, daysSupply: 30, covered: true, tier: 5, unitCost: 100, isBrand: true, isInsulin: false }],
      { startMonth: 1, channel: 'retail_std', subsidy: { full: true, genericCopay: 5.1, brandCopay: 12.65 } });
    expect(e.monthly[0]).toBe(12.65);
    expect(e.drugOutOfPocket).toBe(151.8);
  });

  it('drugs not on the formulary are full price and do not count toward the cap', () => {
    const e = estimate(plan, [{ rxcui: '4', label: 'uncovered', quantity: 30, daysSupply: 30, covered: false, tier: null, unitCost: 2, isBrand: true, isInsulin: false }], { startMonth: 11, channel: 'retail_std' });
    expect(e.months).toBe(2);
    expect(e.notCoveredCost).toBe(120);
    expect(e.drugOutOfPocket).toBe(120);
  });

  it('90-day fills happen every third month', () => {
    const e = estimate(plan, [{ rxcui: '1', label: 'generic', quantity: 90, daysSupply: 90, covered: true, tier: 2, unitCost: 0.5, isBrand: false, isInsulin: false }], { startMonth: 1, channel: 'retail_std' });
    expect(e.drugs[0]!.fills).toBe(4);
    expect(e.drugOutOfPocket).toBe(120);
  });
});
