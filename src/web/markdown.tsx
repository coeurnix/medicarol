// A small, safe Markdown renderer for Carol's answers. Builds Preact elements directly (never innerHTML),
// so model output can't inject markup. Supports paragraphs, headings, lists, tables, bold/italic, links
// (https, tel, mailto only), [S#] citations, and one <details><summary>…</summary>…</details> section.

import type { ComponentChildren, JSX } from 'preact';
import { type Card, parseSlides, spokenIndex } from '../shared/slides';

type CiteHandler = (id: string) => void;

const SAFE_URL = /^(https:\/\/|http:\/\/|tel:|mailto:)/i;

// Words the renderer itself shows or announces, in the person's language (set by the app).
const LABELS = { source: 'Source', table: 'Table', readCard: 'Read this card', stopCard: 'Stop reading', more: 'More details' };
export function setMarkdownLabels(l: typeof LABELS): void { Object.assign(LABELS, l); }

/** Wrap each word in a span (for highlighting the word being spoken). */
function wordSpans(text: string, key: number): ComponentChildren[] {
  return text.split(/(\s+)/).map((part, i) => (part && !/^\s+$/.test(part) ? <span key={`w${key}-${i}`} class="w">{part}</span> : part));
}

function inline(text: string, onCite: CiteHandler | undefined, key = 0, words = false): ComponentChildren[] {
  const plain = (t: string, k: number) => (words ? wordSpans(t, k) : [t]);
  const out: ComponentChildren[] = [];
  const re = /(\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)|\[(S\d+(?:\s*[,;]\s*S\d+)*)\]|`([^`]+)`|(https:\/\/[^\s)<]+[^\s)<.,;:]))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = key;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(...plain(text.slice(last, m.index), k * 7 + 1));
    k++;
    if (m[2] || m[3]) out.push(<strong key={k}>{inline(m[2] ?? m[3]!, onCite, k * 100, words)}</strong>);
    else if (m[4]) out.push(<em key={k}>{inline(m[4], onCite, k * 100, words)}</em>);
    else if (m[5] && m[6]) {
      const href = m[6];
      out.push(SAFE_URL.test(href) ? <a key={k} href={href} target={href.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer">{plain(m[5], k * 7 + 2)}</a> : plain(m[5], k * 7 + 2));
    } else if (m[7]) {
      for (const id of m[7].match(/S\d+/g) ?? []) {
        out.push(onCite
          ? <button key={`${k}-${id}`} type="button" class="cite" onClick={() => onCite(id)} aria-label={`${LABELS.source} ${id.slice(1)}`}>{id.slice(1)}</button>
          : <sup key={`${k}-${id}`}>[{id.slice(1)}]</sup>);
      }
    } else if (m[8]) out.push(<code key={k}>{m[8]}</code>);
    else if (m[9]) out.push(<a key={k} href={m[9]} target="_blank" rel="noopener noreferrer">{m[9].replace(/^https:\/\/(www\.)?/, '')}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...plain(text.slice(last), k * 7 + 3 + 100000));
  return out;
}

const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function blocks(md: string, onCite?: CiteHandler, words = false): JSX.Element[] {
  const lines = md.replace(/\r/g, '').split('\n');
  const out: JSX.Element[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = Math.min(4, h[1]!.length + 1);
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4';
      out.push(<Tag key={k++}>{inline(h[2]!, onCite, 0, words)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(lines[i++]!);
      const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
      const [head, ...rest] = body;
      // Column names as plain text, so small screens can show each row as a labeled block (see styles.css).
      const labels = head ? cells(head).map((c) => c.replace(/\*\*|__|\[(S\d+[^\]]*)\]/g, '').trim()) : [];
      out.push(
        <div class="table-wrap" key={k++} tabIndex={0} role="region" aria-label={LABELS.table}>
          <table>
            {head && <thead><tr>{cells(head).map((c, j) => <th key={j} scope="col">{inline(c, onCite, 0, words)}</th>)}</tr></thead>}
            <tbody>{rest.map((r, ri) => <tr key={ri}>{cells(r).map((c, j) => (j === 0 ? <th key={j} scope="row">{inline(c, onCite, 0, words)}</th> : <td key={j} data-label={labels[j] || undefined}>{inline(c, onCite, 0, words)}</td>))}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const isUl = (l: string) => /^\s*[-*•]\s+/.test(l);
    const isOl = (l: string) => /^\s*\d+[.)]\s+/.test(l);
    if (isUl(line) || isOl(line)) {
      const ordered = isOl(line);
      const items: string[] = [];
      while (i < lines.length && (ordered ? isOl(lines[i]!) : isUl(lines[i]!))) {
        let item = lines[i++]!.replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/, '');
        while (i < lines.length && lines[i]!.trim() && /^\s{2,}\S/.test(lines[i]!) && !isUl(lines[i]!) && !isOl(lines[i]!)) item += ` ${lines[i++]!.trim()}`;
        items.push(item);
      }
      const lis = items.map((it, j) => <li key={j}>{inline(it, onCite, 0, words)}</li>);
      out.push(ordered ? <ol key={k++}>{lis}</ol> : <ul key={k++}>{lis}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4})\s/.test(lines[i]!) && !/^\s*\|/.test(lines[i]!) && !isUl(lines[i]!) && !isOl(lines[i]!)) para.push(lines[i++]!.trim());
    out.push(<p key={k++}>{inline(para.join(' '), onCite, 0, words)}</p>);
  }
  return out;
}

export interface CardReading { onRead: (card: Card, key: string) => void; reading: string | null; prefix: string }

/**
 * A card. Lists and tables Carol reads aloud are part of her words, shown plainly. Cards she only shows (::: fences)
 * are optional extra detail, collapsed under their title, so the only text in view is what she says.
 * Opened, they offer "Read this card" for people who listen rather than read.
 */
export function CardView({ card, onCite, words, read, cardKey }: { card: Card; onCite?: CiteHandler; words?: boolean; read?: CardReading; cardKey?: string }) {
  if (card.spoken) return <div class="spoken-block">{blocks(card.body, onCite, !!words)}</div>;
  const key = `${read?.prefix ?? ''}:${cardKey ?? ''}`;
  return (
    <details class={`more card-${card.kind}${card.complete ? '' : ' pending'}`}>
      <summary>{card.title ? inline(card.title, onCite) : LABELS.more}</summary>
      <div class="more-body">
        {blocks(card.body, onCite)}
        {read && card.complete && (
          <button type="button" class="linklike card-read" aria-pressed={read.reading === key} onClick={() => read.onRead(card, key)}>
            {read.reading === key ? LABELS.stopCard : LABELS.readCard}
          </button>
        )}
      </div>
    </details>
  );
}

/** The main part of an answer as steps (paragraph + cards). Spoken steps carry data-p for highlighting. */
export function Steps({ text, onCite, speakable, read }: { text: string; onCite?: CiteHandler; speakable?: boolean; read?: CardReading }) {
  const steps = parseSlides(text);
  const idx = spokenIndex(steps);
  return (
    <>
      {steps.map((s, i) => (
        <div key={i} class="step" data-p={idx[i] ?? undefined}>
          {s.say && blocks(s.say, onCite, speakable)}
          {s.cards.map((c, j) => <CardView key={j} card={c} onCite={onCite} words={speakable} read={read} cardKey={`${i}.${j}`} />)}
        </div>
      ))}
    </>
  );
}

/**
 * slides: render the main part as steps with cards (Carol's answers). speakable: also wrap spoken words in spans
 * so the step and word being read aloud can be highlighted (see speech highlighting in the app).
 */
export function Markdown({ text, onCite, open, speakable, slides, read }: { text: string; onCite?: CiteHandler; open?: boolean; speakable?: boolean; slides?: boolean; read?: CardReading }) {
  const start = text.search(/<details>/i);
  const main = start < 0 ? text : text.slice(0, start);
  const mainBlocks = slides || speakable ? <Steps text={main} onCite={onCite} speakable={speakable} read={read} /> : blocks(main, onCite);
  if (start < 0) return <>{mainBlocks}</>;
  let rest = text.slice(start).replace(/<details>/i, '').replace(/<\/details>[\s\S]*$/i, '');
  let summary = 'More detail';
  const s = /<summary>([\s\S]*?)<\/summary>/i.exec(rest);
  if (s) { summary = s[1]!.trim(); rest = rest.replace(s[0], ''); }
  const after = /<\/details>([\s\S]*)$/i.exec(text)?.[1] ?? '';
  return (
    <>
      {mainBlocks}
      <details open={open}>
        <summary>{summary.replace(/<[^>]+>/g, '')}</summary>
        {blocks(rest, onCite)}
      </details>
      {after.trim() && blocks(after, onCite)}
    </>
  );
}
