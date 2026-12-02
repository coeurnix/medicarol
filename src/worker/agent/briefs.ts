// Topic briefs (counseling/briefs/*.md): verified reference notes for one counseling area each, at the depth a SHIBA
// counselor's reference sheet has. Carol loads one with get_topic_brief when a question touches its topic, instead
// of piecing details together from search fragments. Each fact carries its sources ([src: id, ...]), which become
// Carol's usual [S#] citations; amounts are {fact_key} placeholders filled from the facts table for the plan year.

import changingPlans from '../../../counseling/briefs/changing-plans.md?raw';
import drugs from '../../../counseling/briefs/drugs.md?raw';
import enrollment from '../../../counseling/briefs/enrollment.md?raw';
import helpPaying from '../../../counseling/briefs/help-paying.md?raw';
import medicareAdvantage from '../../../counseling/briefs/medicare-advantage.md?raw';
import medicareAndOhp from '../../../counseling/briefs/medicare-and-ohp.md?raw';
import medigap from '../../../counseling/briefs/medigap.md?raw';
import originalCosts from '../../../counseling/briefs/original-medicare-costs.md?raw';
import type { ToolContext } from '../tools/context';
import { getMedicareFacts } from '../tools/knowledge';

export interface Brief { id: string; title: string; useWhen: string; body: string }

const SOURCES: Record<string, string> = {
  'enrollment': enrollment,
  'changing-plans': changingPlans,
  'help-paying': helpPaying,
  'medicare-and-ohp': medicareAndOhp,
  'medigap': medigap,
  'medicare-advantage': medicareAdvantage,
  'original-medicare-costs': originalCosts,
  'drugs': drugs,
};

export function parseBrief(id: string, md: string): Brief {
  const text = md.replace(/<!--[\s\S]*?-->/g, '').trim();
  const title = /^# (.+)$/m.exec(text)?.[1]?.trim() ?? id;
  const useWhen = /^Use when:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  const body = text.replace(/^# .+$/m, '').replace(/^Use when:.*$/m, '').trim();
  return { id, title, useWhen, body };
}

export const BRIEFS: Brief[] = Object.entries(SOURCES).map(([id, md]) => parseBrief(id, md));
export const BRIEF_IDS = BRIEFS.map((b) => b.id);

const PLACEHOLDER = /\{(\w+)\}/g;
const SRC = /\[src:\s*([^\]]+)\]/g;

function money(v: number): string {
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/**
 * Fill {fact_key} placeholders from the facts table ({year} = the year of the figures used). Returns the text and the
 * citation codes of the facts used. Throws if a placeholder has no fact, so a typo can't reach a person.
 */
export async function fillFacts(ctx: ToolContext, text: string, year?: number): Promise<{ text: string; cites: string[] }> {
  const keys = [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!).filter((k) => k !== 'year'))];
  const cites: string[] = [];
  let used: number | undefined;
  if (keys.length) {
    const { facts, missing } = await getMedicareFacts(ctx, { keys, year: year ?? null });
    // A figure first published for a later year (e.g. a new copay level) is used with its year shown.
    const later = missing?.length ? (await getMedicareFacts(ctx, { keys: missing, year: 9999 })).facts : [];
    const byKey = new Map([...facts, ...later].map((f) => [f.key, f]));
    const wanted = year ?? ctx.defaultYear;
    text = text.replace(PLACEHOLDER, (all, k: string) => {
      if (k === 'year') return all;
      const f = byKey.get(k);
      if (!f) return all;
      if (f.year <= wanted) used = Math.max(used ?? 0, f.year);
      if (!cites.includes(f.source)) cites.push(f.source);
      const v = typeof f.value === 'number' ? money(f.value) : String(f.value);
      return f.year > wanted ? `${v} (${f.year} figure)` : v;
    });
  }
  text = text.replace(/\{year\}/g, String(used ?? year ?? ctx.defaultYear));
  const left = /\{(\w+)\}/.exec(text);
  if (left) throw new Error(`missing fact: ${left[1]}`);
  return { text, cites };
}

/** The get_topic_brief tool: the brief with amounts filled in and [src: ...] turned into citation codes. */
export async function getTopicBrief(ctx: ToolContext, args: { topic: string; year?: number | null }) {
  const brief = BRIEFS.find((b) => b.id === args.topic);
  if (!brief) return { error: `Unknown topic. Topics: ${BRIEF_IDS.join(', ')}` };
  const year = args.year ?? ctx.defaultYear;
  const { text } = await fillFacts(ctx, brief.body, year);
  const cited = text.replace(SRC, (_, ids: string) => `[${ids.split(',').map((s) => ctx.cite(s.trim())).join(', ')}]`);
  return {
    topic: brief.id,
    title: brief.title,
    year,
    note: 'Verified reference notes. Use them over search results that disagree; cite the [S#] codes given. Amounts are for the year shown (a later figure may not be published yet). Not everything here applies to this person: use what does.',
    text: cited,
  };
}

/** The list of briefs in Carol's instructions. */
export function briefsPrompt(): string {
  return [
    '# Topic briefs',
    '',
    'Verified reference notes, one per counseling area. When a question touches one of these topics, call',
    'get_topic_brief for it first (alongside your other lookups; more than one if needed). Briefs hold the detail',
    'a SHIBA counselor would know: use them for rules and amounts, cite their [S#] codes, and search only for what',
    'they don\'t cover.',
    '',
    ...BRIEFS.map((b) => `- ${b.id}: ${b.title}. Use when: ${b.useWhen}`),
  ].join('\n');
}
