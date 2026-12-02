// Deterministic conversion of Carol's written answer into the words that are spoken aloud.
// Speaking the written answer itself (minus formatting) keeps amounts, dates and warnings identical
// in both forms. Content inside "More detail" sections is not spoken unless the person opens it.

import type { Lang } from './types';

const DETAIL_BLOCK = /<details>[\s\S]*?<\/details>/gi;

/** Citation markers: [S1], and combined forms like [S1, S2] or [S1; S3]. */
export const CITATION = /\s?\[S\d+(?:\s*[,;]\s*S\d+)*\]/g;

/** The source ids (S1, S2, ...) cited anywhere in a text. */
export function citedIds(text: string): string[] {
  return [...text.matchAll(CITATION)].flatMap((m) => m[0].match(/S\d+/g) ?? []);
}

/**
 * Add text to the end of an answer's "More detail" section (the last <details> block), creating the section if the
 * answer has none. Used by the completeness check; detail is shown, not spoken.
 */
export function addDetails(markdown: string, addition: string, lang: Lang): string {
  const close = [...markdown.matchAll(/<\/details>/gi)].pop();
  if (close?.index !== undefined) {
    return `${markdown.slice(0, close.index).trimEnd()}\n\n${addition.trim()}\n\n${markdown.slice(close.index)}`;
  }
  const summary = lang === 'es' ? 'Más detalles' : 'More detail';
  return `${markdown.trimEnd()}\n\n<details><summary>${summary}</summary>\n\n${addition.trim()}\n\n</details>`;
}

/** Main (spoken) part of an answer: everything outside <details> blocks. */
export function mainPart(markdown: string): string {
  return markdown.replace(DETAIL_BLOCK, '').trim();
}

/** Turn Markdown into plain sentences suitable for text-to-speech. */
export function toSpeech(markdown: string, lang: Lang): string {
  let s = mainPart(markdown);
  s = s.replace(/^\s*:::[^\n]*\n[\s\S]*?^\s*:::\s*$/gm, '').replace(/^\s*:::.*$/gm, '');   // cards are shown, not read (see slides.ts)
  s = s.replace(CITATION, '');                                  // citation markers
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');                   // images
  s = s.replace(/\[([^\]]+)\]\((?:https?:|mailto:|tel:)[^)]*\)/g, '$1'); // links -> text
  s = s.replace(/```[\s\S]*?```/g, '');
  s = s.replace(/`([^`]+)`/g, '$1');
  s = s.replace(/^\s*\|.*\|\s*$/gm, (row) => tableRow(row));    // table rows -> sentences
  s = s.replace(/^#{1,6}\s*(.+)$/gm, (_m, h: string) => endSentence(h));
  s = s.replace(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/gm, (_m, item: string) => endSentence(item));
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1');
  s = s.replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?]|$)/g, '$1$2').replace(/(^|\s)_([^_\n]+)_(?=\s|[.,;:!?]|$)/g, '$1$2');
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/\bvs\.?\b/gi, lang === 'es' ? 'frente a' : 'versus');
  s = s.replace(/\be\.g\.,?/gi, lang === 'es' ? 'por ejemplo,' : 'for example,');
  s = s.replace(/\bi\.e\.,?/gi, lang === 'es' ? 'es decir,' : 'that is,');
  s = s.replace(/\bSHIBA\b/g, 'SHIBA');
  s = s.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').replace(/\s+([.,;:!?])/g, '$1');
  return s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
}

function endSentence(text: string): string {
  const t = text.trim();
  return /[.!?:]$/.test(t) ? t : `${t}.`;
}

function tableRow(row: string): string {
  if (/^\s*\|?\s*:?-{2,}/.test(row)) return '';
  const cells = row.split('|').map((c) => c.trim()).filter(Boolean);
  return cells.length ? endSentence(cells.join(', ')) : '';
}

/** Split speech into chunks (paragraphs, max ~600 chars) so playback can start quickly. */
export function speechChunks(text: string, max = 600): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (para.length <= max) { if (para.trim()) out.push(para.trim()); continue; }
    let buf = '';
    for (const sentence of para.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [para]) {
      if ((buf + sentence).length > max && buf) { out.push(buf.trim()); buf = ''; }
      buf += sentence;
    }
    if (buf.trim()) out.push(buf.trim());
  }
  // Merge very short chunks with the next to avoid choppy playback.
  const merged: string[] = [];
  for (const c of out) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.length < 120 && (last + ' ' + c).length <= max) merged[merged.length - 1] = `${last} ${c}`;
    else merged.push(c);
  }
  return merged;
}

const NUMBER_WORDS_EN: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/**
 * Extract the significant numbers (money, percentages, years, days) from a text, for checking that
 * what was spoken matches what was written. Spoken transcripts often say "215 dollars and 70 cents";
 * both forms normalize to 215.7.
 */
export function significantNumbers(text: string): number[] {
  let t = text.toLowerCase().replace(/(\d),(\d{3})/g, '$1$2');
  t = t.replace(/(\d+)\s*(?:dollars?|dólares?)\s*(?:and|y|con)\s*(\d{1,2})\s*(?:cents?|centavos?)/g, (_m, d: string, c: string) => `${d}.${c.padStart(2, '0')}`);
  t = t.replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[-\s](one|two|three|four|five|six|seven|eight|nine)\b/g,
    (_m, a: string, b: string) => String((NUMBER_WORDS_EN[a] ?? 0) + (NUMBER_WORDS_EN[b] ?? 0)));
  const nums = (t.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => n >= 2 && !Number.isNaN(n));
  return [...new Set(nums.map((n) => Math.round(n * 100) / 100))].sort((a, b) => a - b);
}

/** Numbers present in the written text but missing from the spoken transcript (empty = consistent). */
export function missingNumbers(written: string, spoken: string): number[] {
  const said = new Set(significantNumbers(spoken));
  return significantNumbers(toSpeechPlain(written)).filter((n) => !said.has(n));
}

function toSpeechPlain(md: string): string {
  return toSpeech(md, 'en');
}

/** Rough spoken length of a written word (syllables plus pauses), for timing word highlights. */
export function wordWeight(word: string): number {
  const w = word.toLowerCase();
  let n: number;
  if (/\d/.test(w)) {
    // "$209.40" is spoken as "two hundred nine dollars and forty cents": about 2 syllables per digit.
    const digits = (w.match(/\d/g) ?? []).length;
    n = 1 + digits * 1.6 + (w.includes('$') ? 1.5 : 0) + (w.includes('%') ? 2 : 0);
  } else {
    n = Math.max(1, (w.match(/[aeiouyáéíóúü]+/g) ?? []).length - (/[^aeiou]e$/.test(w) && w.length > 3 ? 1 : 0));
  }
  if (/[.!?:;]["')\]]*$/.test(w)) n += 1.6;
  else if (/[,]["')\]]*$/.test(w)) n += 0.8;
  return n;
}

/** Spoken length of a word while voice is audible (wordWeight without the pause after punctuation). */
export function voicedWeight(word: string): number {
  return wordWeight(word.replace(/[.!?:;,"')\]]+$/, ''));
}

/** Voiced length of a text (sum of its words), for pacing words to audible speech. */
export function voicedLength(text: string): number {
  return text.split(/\s+/).filter(Boolean).reduce((n, w) => n + voicedWeight(w), 0);
}
