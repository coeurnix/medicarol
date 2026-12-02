import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BRIEFS, briefsPrompt, getTopicBrief, parseBrief } from '../src/worker/agent/briefs';
import { FACT_KEYS_HINT } from '../src/worker/tools/knowledge';
import { STATIC_PROMPT } from '../src/worker/agent/prompt';
import { TOOL_DEFINITIONS } from '../src/worker/tools/index';
import type { ToolContext } from '../src/worker/tools/context';

describe('topic briefs (counseling/briefs)', () => {
  it('every brief has a title, a "Use when" line and facts', () => {
    expect(BRIEFS.length).toBe(8);
    for (const b of BRIEFS) {
      expect(b.title.length, b.id).toBeGreaterThan(5);
      expect(b.useWhen.length, b.id).toBeGreaterThan(20);
      expect(b.body.split('\n').filter((l) => l.startsWith('- ')).length, b.id).toBeGreaterThanOrEqual(8);
    }
  });

  it('every fact cites its sources', () => {
    for (const b of BRIEFS) {
      for (const line of b.body.split('\n').filter((l) => l.startsWith('- '))) {
        expect(line, `${b.id}: ${line.slice(0, 60)}`).toMatch(/\[src: [^\]]+\]$/);
      }
    }
  });

  it('amounts are placeholders for real fact keys, not typed-in numbers', () => {
    // The hint abbreviates pairs ("or_qmb_income_single/couple"); expand them.
    const keys = FACT_KEYS_HINT.split(/,\s*/).flatMap((k) => (k.includes('/') ? [k.split('/')[0]!, k.replace(/_[a-z]+\/(\w+)$/, '_$1')] : [k]));
    for (const b of BRIEFS) {
      for (const [, k] of b.body.matchAll(/\{(\w+)\}/g)) if (k !== 'year') expect(keys, `${b.id}: ${k}`).toContain(k);
      // Dollar amounts that are rules, not yearly figures, are allowed ($0, $5 hospice, $20 disregard).
      for (const [m] of b.body.matchAll(/\$\d+(?:[,.]\d+)*/g)) expect(['$0', '$5', '$20'], `${b.id}: ${m}`).toContain(m);
    }
  });

  it('parses title, use-when and body', () => {
    expect(parseBrief('x', '# Title here\n\nUse when: asked about x.\n\n## Part\n- Fact. [src: a]\n')).toEqual({
      id: 'x', title: 'Title here', useWhen: 'asked about x.', body: '## Part\n- Fact. [src: a]',
    });
  });

  it("are listed in Carol's instructions and offered as a tool", () => {
    for (const b of BRIEFS) expect(STATIC_PROMPT).toContain(`- ${b.id}: `);
    expect(briefsPrompt()).toContain('get_topic_brief');
    const tool = TOOL_DEFINITIONS.find((t) => t.name === 'get_topic_brief') as unknown as { parameters: { properties: { topic: { enum: string[] } } } };
    expect(tool.parameters.properties.topic.enum).toEqual(BRIEFS.map((b) => b.id));
  });
});

describe('get_topic_brief', () => {
  const FACTS = [
    { key: 'lis_copay_generic', year: 2027, value: 5.8 }, { key: 'lis_copay_brand', year: 2027, value: 14.4 },
    { key: 'lis_copay_full_medicaid_qmb', year: 2027, value: 4.9 },
  ].map((f) => ({ ...f, text: null, unit: 'usd', label_en: '', label_es: '', effective: null, source_id: 'medicare-gov:/basics/costs/help/drug-costs', note: null }));
  const ctx = () => {
    const ids = new Map<string, string>();
    return {
      language: 'en', defaultYear: 2027,
      cite: (id: string) => { if (!ids.has(id)) ids.set(id, `S${ids.size + 1}`); return ids.get(id)!; },
      env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: FACTS }) }) }) } },
    } as unknown as ToolContext;
  };

  it('fills amounts and turns sources into citation codes', async () => {
    const r = await getTopicBrief(ctx(), { topic: 'medicare-and-ohp' }) as { text: string };
    expect(r.text).toContain('at most $5.80 generic and $14.40 brand-name');
    expect(r.text).toContain('no more than $4.90 per covered drug');
    expect(r.text).toContain('(in 2027)');
    expect(r.text).not.toMatch(/\[src:|\{\w+\}/);
    expect(r.text).toMatch(/\[S\d+(, S\d+)*\]/);
  });

  it('uses a later year for a figure the requested year lacks, and says so', async () => {
    const rows = (y: number) => FACTS.filter((f) => f.year <= y);
    const c = ctx() as unknown as { env: { DB: { prepare: () => unknown } } };
    c.env.DB.prepare = () => ({ bind: (y: number) => ({ all: async () => ({ results: rows(y).map((f) => (f.key === 'lis_copay_full_medicaid_qmb' ? f : { ...f, year: 2026 })) }) }) });
    const r = await getTopicBrief(c as unknown as ToolContext, { topic: 'medicare-and-ohp', year: 2026 }) as { text: string };
    expect(r.text).toContain('$4.90 (2027 figure)');
    expect(r.text).toContain('(in 2026)');
  });

  it('every brief renders with the real facts files, for this year and next', async () => {
    const all = ['2026', '2027'].flatMap((y) => (JSON.parse(readFileSync(`facts/${y}.json`, 'utf8')) as { year: number; facts: Record<string, unknown>[] }).facts
      .map((f) => ({ key: f.key, year: Number(y), value: f.value ?? null, text: f.text ?? null, unit: f.unit, label_en: '', label_es: '', effective: null, source_id: f.source, note: null })));
    const c = ctx() as unknown as { env: { DB: { prepare: () => unknown } } };
    c.env.DB.prepare = () => ({ bind: (y: number) => ({ all: async () => ({ results: all.filter((f) => f.year <= y).sort((a, b) => b.year - a.year) }) }) });
    for (const year of [2026, 2027]) {
      for (const b of BRIEFS) {
        const r = await getTopicBrief(c as unknown as ToolContext, { topic: b.id, year }) as { text?: string; error?: string };
        expect(r.error, `${b.id} ${year}`).toBeUndefined();
        expect(r.text, `${b.id} ${year}`).not.toMatch(/\{\w+\}|\[src:/);
      }
    }
  });

  it('refuses unknown topics', async () => {
    expect(await getTopicBrief(ctx(), { topic: 'nope' })).toHaveProperty('error');
  });
});
