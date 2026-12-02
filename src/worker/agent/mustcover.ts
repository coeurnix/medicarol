// The "must cover" list (counseling/must-cover.md): exact, sourced statements of the rules a SHIBA counselor would
// make sure a person knows. Carol's instructions include them, and the completeness check (check.ts) adds the ones
// an answer left out, word for word, with citations.

import source from '../../../counseling/must-cover.md?raw';
import type { Lang } from '../../shared/types';
import type { ToolContext } from '../tools/context';
import { fillFacts } from './briefs';

export interface MustCoverItem {
  id: string;
  topic: string;
  when: string;
  sources: string[];
  sourcesEs: string[];
  en: string;
  es: string;
}

const FIELDS: Record<string, keyof MustCoverItem> = { 'When': 'when', 'Sources': 'sources', 'Sources (es)': 'sourcesEs', 'EN': 'en', 'ES': 'es' };

/** Parse the Markdown list. Each item is a `### id` heading followed by one-line `Field: value` entries. */
export function parseMustCover(md: string): MustCoverItem[] {
  const items: MustCoverItem[] = [];
  let topic = '';
  for (const block of md.replace(/<!--[\s\S]*?-->/g, '').split(/^(?=##+ )/m)) {
    const h2 = /^## ([\w-]+):/.exec(block);
    if (h2) { topic = h2[1]!; continue; }
    const h3 = /^### ([\w-]+)\s*$/m.exec(block);
    if (!h3) continue;
    const item: MustCoverItem = { id: h3[1]!, topic, when: '', sources: [], sourcesEs: [], en: '', es: '' };
    for (const line of block.split(/\r?\n/)) {
      const m = /^(When|Sources \(es\)|Sources|EN|ES):\s*(.*)$/.exec(line);
      if (!m) continue;
      const key = FIELDS[m[1]!]!;
      if (key === 'sources' || key === 'sourcesEs') item[key] = m[2]!.split(',').map((s) => s.trim()).filter(Boolean);
      else item[key] = m[2]!.trim();
    }
    items.push(item);
  }
  return items;
}

export const MUST_COVER = parseMustCover(source);
export const MUST_COVER_IDS = MUST_COVER.map((i) => i.id);

const PLACEHOLDER = /\{(\w+)\}/g;

/** The list as it appears in Carol's instructions (amounts point to get_medicare_facts). */
export function mustCoverPrompt(items = MUST_COVER): string {
  const lines = [
    '# Must cover',
    '',
    'Key rules, each checked against official sources (Medicare.gov, Social Security, SHIBA\'s Oregon guide, the Oregon',
    'Division of Financial Regulation). When an item\'s "When" applies and the conversation hasn\'t covered it yet, make',
    'its point: in a spoken step if it is central to the question, otherwise in "More detail". State these rules as',
    'written here; if a search result disagrees, trust this list (some published copies of rules are outdated) and',
    'cite a search result that matches. {key} means the current amount from get_medicare_facts.',
  ];
  let topic = '';
  for (const i of items) {
    if (i.topic !== topic) { topic = i.topic; lines.push('', `## ${topic}`); }
    lines.push('', `- ${i.id}. When: ${i.when}`, `  ${i.en}`);
  }
  return lines.join('\n');
}

/** An item's text in the person's language, with current amounts filled in and citations attached. */
export async function renderItem(ctx: ToolContext, item: MustCoverItem, lang: Lang): Promise<string> {
  let text = lang === 'es' ? item.es : item.en;
  const ids = lang === 'es' && item.sourcesEs.length ? item.sourcesEs : item.sources;
  const cites = ids.map((id) => ctx.cite(id));
  const filled = await fillFacts(ctx, text);
  text = filled.text;
  for (const c of filled.cites) if (!cites.includes(c)) cites.push(c);
  return `${text} [${cites.join(', ')}]`;
}
