import { describe, expect, it } from 'vitest';
import { MUST_COVER, mustCoverPrompt, parseMustCover, renderItem } from '../src/worker/agent/mustcover';
import { checkConversation, checkRequest } from '../src/worker/agent/check';
import { FACT_KEYS_HINT } from '../src/worker/tools/knowledge';
import { addDetails, mainPart } from '../src/shared/speech';
import type { ToolContext } from '../src/worker/tools/context';

const TOPICS = ['new-to-medicare', 'enrollment-periods', 'medigap', 'help-paying', 'drugs', 'notices-appeals', 'providers', 'other-coverage'];

describe('must-cover list (counseling/must-cover.md)', () => {
  it('every item is complete, with a known topic and a unique id', () => {
    expect(MUST_COVER.length).toBeGreaterThanOrEqual(25);
    expect(new Set(MUST_COVER.map((i) => i.id)).size).toBe(MUST_COVER.length);
    for (const i of MUST_COVER) {
      expect(TOPICS, i.id).toContain(i.topic);
      for (const f of ['when', 'en', 'es'] as const) expect(i[f].length, `${i.id} ${f}`).toBeGreaterThan(10);
      expect(i.sources.length, `${i.id} sources`).toBeGreaterThan(0);
      expect(i.en.split(/\s+/).length, `${i.id} is short`).toBeLessThanOrEqual(90);
    }
  });

  it('amounts are placeholders for real fact keys, the same in both languages', () => {
    for (const i of MUST_COVER) {
      const en = [...i.en.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      const es = [...i.es.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(es, i.id).toEqual(en);
      for (const k of en) if (k !== 'year') expect(FACT_KEYS_HINT, `${i.id}: ${k}`).toContain(k);
      expect(i.en, `${i.id}: amounts must come from facts`).not.toMatch(/\$\d/);
    }
  });

  it('the Oregon birthday rule window is the one in force since 2023', () => {
    const b = MUST_COVER.find((i) => i.id === 'mg-birthday')!;
    expect(b.en).toMatch(/30 days before your birthday through 30 days after/);
    expect(b.es).toMatch(/30 días antes de su cumpleaños hasta 30 días después/);
  });

  it('parses wrapped sections and ignores comments', () => {
    const items = parseMustCover('<!-- ### hidden -->\n## drugs: Drugs\n\n### x-one\nWhen: w\nSources: a, b\nEN: e\nES: s\n');
    expect(items).toEqual([{ id: 'x-one', topic: 'drugs', when: 'w', sources: ['a', 'b'], sourcesEs: [], en: 'e', es: 's' }]);
  });

  it("Carol's instructions list every item in English only", () => {
    const p = mustCoverPrompt();
    for (const i of MUST_COVER) expect(p).toContain(`- ${i.id}. When:`);
    expect(p).not.toContain(MUST_COVER[0]!.es);
  });
});

describe('rendering an item', () => {
  const ctx = (lang: 'en' | 'es') => {
    const ids = new Map<string, string>();
    return {
      language: lang, defaultYear: 2027,
      cite: (id: string) => { if (!ids.has(id)) ids.set(id, `S${ids.size + 1}`); return ids.get(id)!; },
      env: { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [
        { key: 'part_d_oop_threshold', year: 2027, value: 2400, text: null, unit: 'usd', label_en: '', label_es: '', effective: null, source_id: 'cms-landscape-2027', note: null },
      ] }) }) }) } },
    } as unknown as ToolContext;
  };

  it('fills amounts from the facts table and cites the item and fact sources', async () => {
    const item = MUST_COVER.find((i) => i.id === 'dr-oop-cap')!;
    const en = await renderItem(ctx('en'), item, 'en');
    expect(en).toContain('$2,400 in 2027');
    expect(en).toMatch(/\[S1, S2\]$/);
    const es = await renderItem(ctx('es'), item, 'es');
    expect(es).toContain('$2,400 en 2027');
  });
});

describe('adding detail to an answer', () => {
  it('adds to the existing More detail section without changing what is spoken', () => {
    const answer = 'Step one.\n\nStep two.\n\n<details><summary>More detail</summary>\n\nFine print.\n\n</details>';
    const out = addDetails(answer, 'Added point [S3]', 'en');
    expect(out.match(/<details>/g)).toHaveLength(1);
    expect(out).toContain('Fine print.\n\nAdded point [S3]\n\n</details>');
    expect(mainPart(out)).toBe(mainPart(answer));
  });

  it('creates the section when there is none', () => {
    const out = addDetails('Solo un paso.', 'Punto [S1]', 'es');
    expect(out).toBe('Solo un paso.\n\n<details><summary>Más detalles</summary>\n\nPunto [S1]\n\n</details>');
  });
});

describe('completeness check request', () => {
  const req = (message: string) => ({ message, history: [{ role: 'user' as const, text: 'Hi' }, { role: 'assistant' as const, text: 'Hello [S1]' }], profile: { v: 1 } as never });

  it('keeps the fixed rules and list first and identical across requests (cacheable)', () => {
    const a = checkRequest(checkConversation(req('one'), 'answer'), 'm', 'c') as { input: { content: { text: string }[] }[] };
    const b = checkRequest(checkConversation(req('two'), 'other'), 'm', 'c') as { input: { content: { text: string }[] }[] };
    expect(a.input[0]).toEqual(b.input[0]);
    expect(a.input[1]).not.toEqual(b.input[1]);
  });

  it('can only return known item ids', () => {
    const r = checkRequest('x', 'm', 'c') as { tools: { parameters: { properties: { items: { items: { properties: { id: { enum: string[] } } } } } } }[] };
    expect(r.tools[0]!.parameters.properties.items.items.properties.id.enum).toEqual(MUST_COVER.map((i) => i.id));
  });

  it('shows the conversation without citation markers', () => {
    const text = checkConversation(req('Am I covered?'), 'Yes [S2].');
    expect(text).toContain('CAROL: Hello');
    expect(text).not.toContain('[S');
    expect(text).toContain('PERSON (latest): Am I covered?');
  });
});
