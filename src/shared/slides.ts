// Carol's answers as a short series of steps, like slides. Each paragraph is one spoken step; a card written
// right after it (a comparison table, a list, a key fact, a phone number…) is shown while that step is spoken.
//
//   Three plans include your doctor. The lowest premium is $0.
//
//   :::compare Plans that include your doctor
//   | Plan | Premium | Max out-of-pocket |
//   |---|---|---|
//   | … |
//   :::
//
// Explicit cards (::: … :::) are shown, not read aloud: the paragraph carries the essential point. Plain lists
// and tables outside cards (older answers, or a short list Carol wants heard) become cards too, but are read
// aloud as before. One parser drives the written answer, read-aloud, highlighting and the voice stage, so what
// is spoken and what is shown can't drift apart.

import { mainPart, toSpeech } from './speech';
import type { Lang } from './types';

export const CARD_KINDS = ['compare', 'list', 'steps', 'fact', 'contact', 'note'] as const;
export type CardKind = (typeof CARD_KINDS)[number];

export interface Card {
  kind: CardKind;
  title: string;
  body: string;        // Markdown
  spoken: boolean;     // read aloud with its step (plain lists/tables outside ::: fences)
  complete: boolean;   // false while the card is still streaming in
}

export interface Step { say: string; cards: Card[] }

const OPEN = /^\s*:::\s*([a-z]+)?\s*(.*?)\s*$/i;
const CLOSE = /^\s*:::\s*$/;
const isTable = (l: string) => /^\s*\|/.test(l);
const isUl = (l: string) => /^\s*[-*•]\s+/.test(l);
const isOl = (l: string) => /^\s*\d+[.)]\s+/.test(l);
const isList = (l: string) => isUl(l) || isOl(l);

function kindOf(word: string | undefined): CardKind {
  const k = (word ?? '').toLowerCase();
  return (CARD_KINDS as readonly string[]).includes(k) ? (k as CardKind) : 'note';
}

/** Split the main part of an answer (outside "More detail") into steps. */
export function parseSlides(markdown: string): Step[] {
  const lines = mainPart(markdown).replace(/\r/g, '').split('\n');
  const steps: Step[] = [];
  const addStep = (say: string) => steps.push({ say: say.trim(), cards: [] });
  const addCard = (card: Card) => {
    if (!steps.length) addStep('');
    steps[steps.length - 1]!.cards.push(card);
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }

    const open = OPEN.exec(line);
    if (open && !CLOSE.test(line)) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !CLOSE.test(lines[i]!)) body.push(lines[i++]!);
      const complete = i < lines.length;
      i++;   // skip the closing fence
      addCard({ kind: kindOf(open[1]), title: open[2] ?? '', body: body.join('\n').trim(), spoken: false, complete });
      continue;
    }
    if (CLOSE.test(line)) { i++; continue; }   // stray fence

    // A block of text up to the next blank line or fence: paragraph lines become a step; a list or table
    // inside it becomes a spoken card attached to that step.
    let para: string[] = [];
    const flush = () => { if (para.length) addStep(para.map((l) => l.trim().replace(/^#{1,6}\s+/, '')).join(' ')); para = []; };
    while (i < lines.length && lines[i]!.trim() && !OPEN.test(lines[i]!)) {
      const l = lines[i]!;
      if (isTable(l)) {
        flush();
        const rows: string[] = [];
        while (i < lines.length && isTable(lines[i]!)) rows.push(lines[i++]!);
        addCard({ kind: 'compare', title: '', body: rows.join('\n'), spoken: true, complete: true });
      } else if (isList(l)) {
        flush();
        const ordered = isOl(l);
        const items: string[] = [];
        while (i < lines.length && lines[i]!.trim() && (isList(lines[i]!) || /^\s{2,}\S/.test(lines[i]!)) && !OPEN.test(lines[i]!)) items.push(lines[i++]!);
        addCard({ kind: ordered ? 'steps' : 'list', title: '', body: items.join('\n'), spoken: true, complete: true });
      } else {
        para.push(l);
        i++;
      }
    }
    flush();
  }

  // Cards before any text belong with the first spoken step.
  if (steps.length > 1 && !steps[0]!.say) {
    const lead = steps.shift()!;
    steps[0]!.cards.unshift(...lead.cards);
  }
  return steps;
}

/** What is read aloud for a step (Markdown): its paragraph plus any spoken cards. */
export function stepSpeech(step: Step): string {
  return [step.say, ...step.cards.filter((c) => c.spoken).map((c) => c.body)].filter((s) => s.trim()).join('\n\n');
}

/**
 * The spoken steps of an answer, exactly as read aloud one at a time. The written answer marks the same steps
 * (data-p) so the one being spoken can be highlighted.
 */
export function speechParagraphs(markdown: string): string[] {
  return parseSlides(markdown).map(stepSpeech).filter(Boolean);
}

/** Index of each step in the list of spoken steps (null for a step with nothing to say). */
export function spokenIndex(steps: Step[]): (number | null)[] {
  let n = 0;
  return steps.map((s) => (stepSpeech(s) ? n++ : null));
}

/** The whole spoken text of an answer, as plain sentences (one line per step). */
export function spokenText(markdown: string, lang: Lang): string {
  return speechParagraphs(markdown).map((p) => toSpeech(p, lang).replace(/\s*\n+\s*/g, ' ').trim()).filter(Boolean).join('\n');
}

/** An answer as plain text for transcripts and sharing: card fences become a title line. */
export function plainCards(markdown: string): string {
  return markdown.replace(/^\s*:::\s*[a-z]*\s*(.*?)\s*$/gim, (_m, title: string) => (title ? `${title}:` : '')).replace(/\n{3,}/g, '\n\n');
}

/**
 * A card as it is read aloud when someone asks for it ("Read this card"): the title, then tables row by row with
 * each value's column name ("Doctors. Original Medicare: any doctor who takes Medicare. …"), lists item by item.
 */
export function cardSpeech(card: Card): string {
  const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const end = (t: string) => (/[.!?:]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);
  const out: string[] = [];
  if (card.title) out.push(end(card.title));
  const lines = card.body.split('\n');
  const rows = lines.filter((l) => /^\s*\|/.test(l) && !/^\s*\|?\s*:?-{2,}/.test(l));
  if (rows.length >= 2) {
    const head = cells(rows[0]!);
    for (const r of rows.slice(1)) {
      const c = cells(r);
      out.push([end(c[0] ?? ''), ...c.slice(1).map((v, j) => end(head[j + 1] ? `${head[j + 1]}: ${v}` : v))].filter((x) => x !== '.').join(' '));
    }
  }
  const rest = lines.filter((l) => !/^\s*\|/.test(l)).join('\n').trim();
  if (rest) out.push(rest.replace(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/gm, (_m, item: string) => end(item)));
  return out.join('\n\n');
}

/** One spoken unit as sent to text-to-speech: a step (or card part) as plain sentences on one line. */
export function speechUnit(paragraph: string, lang: Lang): string {
  return toSpeech(paragraph, lang).replace(/\n/g, ' ');
}

/**
 * The units read aloud for an answer, in order. While it is still streaming (final = false) the last step may be
 * incomplete, so it is left out unless the "More detail" section has started. The server signs exactly these, and
 * read-aloud only speaks signed units (see worker/speechsig.ts).
 */
export function speechUnits(markdown: string, lang: Lang, final: boolean): string[] {
  const paras = speechParagraphs(markdown);
  const complete = final || /<details>/i.test(markdown) ? paras.length : Math.max(0, paras.length - 1);
  return paras.slice(0, complete).map((p) => speechUnit(p, lang)).filter((s) => s.trim());
}

/** The units of each shown-only card, as read by "Read this card". */
export function cardUnits(markdown: string, lang: Lang): string[] {
  return parseSlides(markdown).flatMap((s) => s.cards).filter((c) => !c.spoken && c.complete)
    .flatMap((c) => speechUnits(cardSpeech(c), lang, true));
}
