import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import type { ToolContext } from '../src/worker/tools/context';
import { findPlans, fullExtraHelpPremium } from '../src/worker/tools/plans';

it('keeps the medical premium when applying Extra Help and distinguishes missing amounts from zero', () => {
  expect(fullExtraHelpPremium({ category: 'MAPD', premium_part_c: 28.30, premium_part_d_lis: 1.15 })).toBe(29.45);
  expect(fullExtraHelpPremium({ category: 'PDP', premium_part_c: null, premium_part_d_lis: 0 })).toBe(0);
  expect(fullExtraHelpPremium({ category: 'MAPD', premium_part_c: null, premium_part_d_lis: 0 })).toBeNull();
  expect(fullExtraHelpPremium({ category: 'PDP', premium_part_c: null, premium_part_d_lis: null })).toBeNull();
});

it('counts filtered matches before limiting rows and keeps general plans in mixed searches', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE plan (year, plan_key, category, snp_type, premium_total, moop_in);
      CREATE TABLE plan_county (year, plan_key, county_fips);
      CREATE TABLE plan_benefit (year, plan_key, item, summary);
      INSERT INTO plan VALUES (2027, 'general', 'MAPD', NULL, 0, 1000),
        (2027, 'dual-a', 'MAPD', 'D-SNP', 10, 1000), (2027, 'dual-b', 'MAPD', 'D-SNP', 20, 1000),
        (2027, 'chronic', 'MAPD', 'C-SNP', 0, 1000), (2027, 'other-county', 'MAPD', 'D-SNP', 0, 1000);
      INSERT INTO plan_county SELECT year, plan_key, CASE WHEN plan_key = 'other-county' THEN 'b' ELSE 'a' END FROM plan;
    `);
    const ctx = {
      defaultYear: 2027, cite: (id: string) => id,
      env: { DB: { prepare: (sql: string) => ({
        bind: (...values: (number | string)[]) => ({ all: () => ({ results: db.prepare(sql).all(...values) }) }),
      }) } },
    } as unknown as ToolContext;
    const query = { county_fips: 'a', include_snp: ['D-SNP'], limit: 1 };
    const only = await findPlans(ctx, { ...query, snp_only: true });
    expect(only).toMatchObject({ matching_plans: 2, shown: 1, plans: [{ plan_key: 'dual-a' }] });
    const mixed = await findPlans(ctx, query);
    expect(mixed).toMatchObject({ matching_plans: 3, shown: 1, plans: [{ plan_key: 'general' }] });
    const none = await findPlans(ctx, { ...query, include_snp: ['I-SNP'], snp_only: true });
    expect(none).toMatchObject({ matching_plans: 0, shown: 0, plans: [] });
  } finally {
    db.close();
  }
});
