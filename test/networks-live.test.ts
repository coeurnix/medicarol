// Optional check against the real plan directories (slow, needs the internet and the local data build):
//   NETWORK_LIVE=1 npx vitest run test/networks-live.test.ts
// Prints, for a sample of Oregon clinicians, what each supported directory reports for that payer's 2027 plans.

import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { ToolContext } from '../src/worker/tools/context';
import { checkProviderNetwork, DIRECTORIES } from '../src/worker/tools/networks';

describe.skipIf(!process.env.NETWORK_LIVE)('network check against live directories', () => {
  it('finds listed and not-listed clinicians for each supported payer', async () => {
    const db = new DatabaseSync('data/build/medicareguide.sqlite', { readOnly: true });
    const ctx = {
      defaultYear: 2027, today: '2026-12-02', cite: (id: string) => id,
      env: { DB: { prepare: (sql: string) => ({ bind: (...v: (string | number)[]) => ({ all: async () => ({ results: db.prepare(sql).all(...v) }) }) }) } },
    } as unknown as ToolContext;
    const npis = (db.prepare(`SELECT npi FROM provider WHERE kind = 1 AND city IN ('Portland', 'Bend', 'Medford', 'Eugene', 'Salem')
      AND (specialty LIKE '%Family Medicine%' OR specialty LIKE '%Internal Medicine%') ORDER BY npi LIMIT 600`).all() as { npi: string }[])
      .filter((_, i) => i % 40 === 0).map((r) => r.npi);
    const tally: Record<string, Record<string, number>> = {};
    for (const dir of DIRECTORIES) {
      const keys = (db.prepare(`SELECT plan_key FROM plan WHERE year = 2027 AND parent_org IN (${dir.parentOrgs.map(() => '?').join(',')}) LIMIT 12`).all(...dir.parentOrgs) as { plan_key: string }[]).map((r) => r.plan_key);
      for (const npi of npis) {
        const t0 = Date.now();
        const r = await checkProviderNetwork(ctx, { npi, plan_keys: keys }) as unknown as { results: { status: string }[] };
        const counts = r.results.reduce<Record<string, number>>((a, x) => ({ ...a, [x.status]: (a[x.status] ?? 0) + 1 }), {});
        console.log(dir.id, npi, JSON.stringify(counts), `${((Date.now() - t0) / 1000).toFixed(1)}s`);
        for (const [k, v] of Object.entries(counts)) (tally[dir.id] ??= {})[k] = (tally[dir.id]![k] ?? 0) + v;
      }
    }
    console.log(JSON.stringify(tally));
    db.close();
    for (const dir of DIRECTORIES) expect(tally[dir.id]?.listed ?? 0, dir.id).toBeGreaterThan(0);
  }, 600_000);
});
