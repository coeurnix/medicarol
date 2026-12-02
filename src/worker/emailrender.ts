// The transcript email: an HTML version (inline styles, table layout, so it looks right in Gmail, Outlook and Apple
// Mail) and a plain-text version. Everything Carol wrote is escaped and rebuilt from a small Markdown subset; links
// are kept only for https, http, tel and mailto. Only signed exchanges reach this point (see speechsig.ts).

import type { Audience, Lang, SourceRef } from '../shared/types';

export interface EmailTurnIn { q: string; a: string; at?: string; sources?: SourceRef[] }
export interface TranscriptEmail { subject: string; html: string; text: string }

const C = {
  paper: '#f4f2ec', card: '#ffffff', ink: '#14212b', soft: '#3d4f5c', line: '#d5dde3', brand: '#0f3d5c',
  accent: '#0b6b62', accentSoft: '#e3f3f1', user: '#e8eef6', sun: '#f6c76b', warnBg: '#fff4cf',
};
const FONT = `-apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`;
const SAFE_URL = /^(https?:\/\/|tel:|mailto:)/i;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const WORDS = {
  en: {
    subject: 'Your conversation with Carol, MediCarol', subjectCounselor: 'MediCarol: conversation about a client',
    tagline: 'Your Medicare Guide', intro: 'Here is your conversation with Carol, MediCarol’s free Medicare guide.',
    introCounselor: 'Here is your conversation with Carol about a client.',
    ai: 'Carol is an AI assistant, not a person. Please confirm important details with Oregon SHIBA or with the plan before making a decision.',
    you: 'You', carol: 'Carol', photo: '(A photo was shared.)', sources: 'Sources', more: 'More detail',
    help: 'Free help from a person', shiba: 'Oregon SHIBA (free Medicare counseling)', medicare: 'Medicare',
    free: 'MediCarol is free and independent. It doesn’t sell insurance, earn commissions, or show ads. It is not connected with or endorsed by the U.S. government, Medicare, or Oregon SHIBA.',
    why: 'You received this email because someone asked MediCarol to send this conversation to this address. MediCarol doesn’t keep the address or the conversation.',
    replies: 'If you reply, your message (and anything quoted in it) goes to the people who run MediCarol. For help with your Medicare choices, please call SHIBA instead.',
    open: 'Open MediCarol', on: 'Conversation from',
  },
  es: {
    subject: 'Su conversación con Carol, MediCarol', subjectCounselor: 'MediCarol: conversación sobre un cliente',
    tagline: 'Su guía de Medicare', intro: 'Aquí está su conversación con Carol, la guía gratuita de Medicare de MediCarol.',
    introCounselor: 'Aquí está su conversación con Carol sobre un cliente.',
    ai: 'Carol es una asistente de inteligencia artificial, no una persona. Confirme los detalles importantes con SHIBA de Oregón o con el plan antes de tomar una decisión.',
    you: 'Usted', carol: 'Carol', photo: '(Se compartió una foto.)', sources: 'Fuentes', more: 'Más detalles',
    help: 'Ayuda gratuita de una persona', shiba: 'SHIBA de Oregón (asesoría gratuita sobre Medicare)', medicare: 'Medicare',
    free: 'MediCarol es gratuito e independiente. No vende seguros, no cobra comisiones ni muestra anuncios. No está afiliado ni respaldado por el gobierno de EE. UU., Medicare ni SHIBA de Oregón.',
    why: 'Recibió este correo porque alguien le pidió a MediCarol que enviara esta conversación a esta dirección. MediCarol no guarda la dirección ni la conversación.',
    replies: 'Si responde, su mensaje (y lo que cite) llega a las personas que administran MediCarol. Para ayuda con sus opciones de Medicare, llame a SHIBA.',
    open: 'Abrir MediCarol', on: 'Conversación del',
  },
} as const;

// ---------------------------------------------------------------- Markdown (Carol's subset) to email HTML

function inline(text: string): string {
  const re = /(\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)|\[(S\d+(?:\s*[,;]\s*S\d+)*)\]|`([^`]+)`|(https:\/\/[^\s)<]+[^\s)<.,;:]))/g;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out += esc(text.slice(last, m.index));
    if (m[2] || m[3]) out += `<strong>${inline(m[2] ?? m[3]!)}</strong>`;
    else if (m[4]) out += `<em>${inline(m[4])}</em>`;
    else if (m[5] && m[6]) out += SAFE_URL.test(m[6]) ? `<a href="${esc(m[6])}" style="color:${C.accent};text-decoration:underline">${inline(m[5])}</a>` : inline(m[5]);
    else if (m[7]) out += (m[7].match(/S\d+/g) ?? []).map((id) => `<sup style="color:${C.accent};font-size:11px;font-weight:600">[${id.slice(1)}]</sup>`).join('');
    else if (m[8]) out += `<code>${esc(m[8])}</code>`;
    else if (m[9]) out += `<a href="${esc(m[9])}" style="color:${C.accent};text-decoration:underline">${esc(m[9].replace(/^https:\/\/(www\.)?/, ''))}</a>`;
    last = m.index + m[0].length;
  }
  return out + esc(text.slice(last));
}

const P = `margin:0 0 12px;font-size:16px;line-height:1.55;color:${C.ink}`;
const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function table(rows: string[]): string {
  const body = rows.filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r));
  const [head, ...rest] = body;
  const th = `padding:8px 10px;border-bottom:2px solid ${C.line};text-align:left;font-size:14px;color:${C.brand}`;
  const td = `padding:8px 10px;border-bottom:1px solid ${C.line};font-size:14px;color:${C.ink};vertical-align:top`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:0 0 14px">`
    + (head ? `<tr>${cells(head).map((c) => `<th style="${th}">${inline(c)}</th>`).join('')}</tr>` : '')
    + rest.map((r) => `<tr>${cells(r).map((c, j) => `<td style="${td}${j === 0 ? ';font-weight:600' : ''}">${inline(c)}</td>`).join('')}</tr>`).join('')
    + '</table>';
}

/** Carol's answer as email HTML: steps, lists, tables, cards (titled boxes) and the "More detail" section. */
export function answerHtml(md: string, lang: Lang): string {
  const lines = md.replace(/\r/g, '').split('\n');
  let html = '';
  let i = 0;
  const isUl = (l: string) => /^\s*[-*•]\s+/.test(l);
  const isOl = (l: string) => /^\s*\d+[.)]\s+/.test(l);
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const details = /^\s*<details>\s*<summary>(.*?)(<\/summary>)?\s*$/i.exec(line);
    if (details) {
      html += `<div style="margin:16px 0 8px;padding-top:12px;border-top:1px solid ${C.line};font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${C.soft}">${inline((details[1] ?? '').trim() || WORDS[lang].more)}</div>`;
      i++;
      continue;
    }
    if (/^\s*<\/?(details|summary)>\s*$/i.test(line)) { i++; continue; }
    const open = /^\s*:::\s*([a-z]+)?\s*(.*?)\s*$/i.exec(line);
    if (open && !/^\s*:::\s*$/.test(line)) {
      const inner: string[] = [];
      i++;
      while (i < lines.length && !/^\s*:::\s*$/.test(lines[i]!)) inner.push(lines[i++]!);
      i++;
      html += `<div style="margin:4px 0 14px;padding:12px 14px;border:1px solid ${C.line};border-radius:10px;background:#fafbfc">`
        + (open[2] ? `<div style="font-size:14px;font-weight:700;color:${C.brand};margin:0 0 8px">${inline(open[2])}</div>` : '')
        + answerHtml(inner.join('\n'), lang) + '</div>';
      continue;
    }
    if (/^\s*:::\s*$/.test(line)) { i++; continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { html += `<p style="${P};font-weight:700;color:${C.brand}">${inline(h[2]!)}</p>`; i++; continue; }
    if (/^\s*\|/.test(line)) {
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(lines[i++]!);
      html += table(rows);
      continue;
    }
    if (isUl(line) || isOl(line)) {
      const ordered = isOl(line);
      const items: string[] = [];
      while (i < lines.length && (ordered ? isOl(lines[i]!) : isUl(lines[i]!))) {
        let item = lines[i++]!.replace(ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/, '');
        while (i < lines.length && lines[i]!.trim() && /^\s{2,}\S/.test(lines[i]!) && !isUl(lines[i]!) && !isOl(lines[i]!)) item += ` ${lines[i++]!.trim()}`;
        items.push(item);
      }
      const tag = ordered ? 'ol' : 'ul';
      html += `<${tag} style="margin:0 0 12px;padding-left:22px">${items.map((it) => `<li style="margin:0 0 6px;font-size:16px;line-height:1.5;color:${C.ink}">${inline(it)}</li>`).join('')}</${tag}>`;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,4})\s/.test(lines[i]!) && !/^\s*\|/.test(lines[i]!) && !isUl(lines[i]!) && !isOl(lines[i]!)
      && !/^\s*:::/.test(lines[i]!) && !/^\s*<\/?(details|summary)/i.test(lines[i]!)) para.push(lines[i++]!.trim());
    if (para.length) html += `<p style="${P}">${inline(para.join(' '))}</p>`;
    else i++;
  }
  return html;
}

/** Plain-text version of an answer (for the text/plain part). */
export function answerText(md: string): string {
  return md
    .replace(/^\s*:::\s*[a-z]*\s*(.*)$/gim, (_, title: string) => (title ? `${title}:` : ''))
    .replace(/<summary>([\s\S]*?)<\/summary>/gi, '\n$1:')
    .replace(/<\/?details>/gi, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/\[(S\d+(?:\s*[,;]\s*S\d+)*)\]/g, (_, ids: string) => (ids.match(/S\d+/g) ?? []).map((id) => `[${id.slice(1)}]`).join(''))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- the email

function when(iso: string | undefined, lang: Lang, timeZone: string | undefined, style: 'date' | 'time'): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = style === 'date' ? { dateStyle: 'long' } : { hour: 'numeric', minute: '2-digit' };
  try { return d.toLocaleString(lang === 'es' ? 'es-US' : 'en-US', { ...opts, timeZone }); } catch { return d.toLocaleString(lang === 'es' ? 'es-US' : 'en-US', { ...opts, timeZone: 'America/Los_Angeles' }); }
}

export function transcriptEmail(turns: EmailTurnIn[], opts: { lang: Lang; audience: Audience; timeZone?: string; appUrl: string; replies?: boolean }): TranscriptEmail {
  const w = WORDS[opts.lang];
  const date = when(turns[0]?.at, opts.lang, opts.timeZone, 'date') || when(new Date().toISOString(), opts.lang, opts.timeZone, 'date');
  const subject = `${opts.audience === 'counselor' ? w.subjectCounselor : w.subject} (${date})`;
  const label = (who: string, time: string) => `<div style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${C.soft};margin:0 0 6px">${who}${time ? `<span style="font-weight:400;letter-spacing:0;text-transform:none"> · ${esc(time)}</span>` : ''}</div>`;

  const blocks = turns.map((t) => {
    const time = when(t.at, opts.lang, opts.timeZone, 'time');
    const question = t.q.trim() ? esc(t.q.trim()).replace(/\n/g, '<br>') : `<em>${w.photo}</em>`;
    const sources = (t.sources ?? []).filter((s) => SAFE_URL.test(s.url));
    return `
<tr><td style="padding:18px 28px 0">
  ${label(w.you, time)}
  <div style="background:${C.user};border-radius:12px;padding:12px 14px;font-size:16px;line-height:1.5;color:${C.ink}">${question}</div>
</td></tr>
<tr><td style="padding:16px 28px 4px">
  ${label(`<span style="display:inline-block;width:20px;height:20px;line-height:20px;border-radius:10px;background:${C.accent};color:#fff;text-align:center;font-size:11px;margin-right:6px;vertical-align:middle">C</span>${w.carol}`, '')}
  ${answerHtml(t.a, opts.lang)}
  ${sources.length ? `<div style="margin:4px 0 0;padding:10px 12px;background:${C.accentSoft};border-radius:10px">
    <div style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${C.accent};margin:0 0 6px">${w.sources}</div>
    ${sources.map((s) => `<div style="font-size:13px;line-height:1.45;color:${C.soft};margin:0 0 4px">[${esc(s.id.slice(1))}] <a href="${esc(s.url)}" style="color:${C.accent};text-decoration:underline">${esc(s.title)}</a>${s.publisher ? ` — ${esc(s.publisher)}` : ''}${s.year ? `, ${s.year}` : ''}</div>`).join('')}
  </div>` : ''}
</td></tr>
<tr><td style="padding:14px 28px 0"><div style="border-top:1px solid ${C.line}"></div></td></tr>`;
  }).join('');

  const html = `<!doctype html>
<html lang="${opts.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${C.paper};font-family:${FONT}">
<div style="display:none;max-height:0;overflow:hidden">${esc(opts.audience === 'counselor' ? w.introCounselor : w.intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:${C.card};border-radius:16px;overflow:hidden;border:1px solid ${C.line}">
<tr><td style="background:${C.brand};padding:22px 28px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="vertical-align:middle"><div style="font-size:24px;font-weight:800;color:#ffffff;letter-spacing:-.01em">MediCarol</div>
      <div style="font-size:14px;color:#cfe3f1;margin-top:2px">${w.tagline}</div></td>
    <td align="right" style="vertical-align:middle"><span style="display:inline-block;width:40px;height:40px;border-radius:20px;background:${C.sun}"></span></td>
  </tr></table>
</td></tr>
<tr><td style="padding:22px 28px 4px">
  <p style="${P}">${esc(opts.audience === 'counselor' ? w.introCounselor : w.intro)}</p>
  <p style="margin:0;font-size:14px;color:${C.soft}">${w.on} ${esc(date)}</p>
</td></tr>
<tr><td style="padding:14px 28px 0"><div style="background:${C.warnBg};border-radius:10px;padding:10px 12px;font-size:14px;line-height:1.45;color:#5c4300">${w.ai}</div></td></tr>
${blocks}
<tr><td style="padding:20px 28px 8px">
  <div style="font-size:16px;font-weight:700;color:${C.brand};margin:0 0 6px">${w.help}</div>
  <p style="margin:0 0 4px;font-size:15px;color:${C.ink}">${w.shiba}: <a href="tel:+18007224134" style="color:${C.accent};font-weight:600">1-800-722-4134</a></p>
  <p style="margin:0 0 14px;font-size:15px;color:${C.ink}">${w.medicare}: <a href="tel:+18006334227" style="color:${C.accent};font-weight:600">1-800-633-4227</a> (TTY 1-877-486-2048)</p>
  <a href="${esc(opts.appUrl)}" style="display:inline-block;background:${C.accent};color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:10px 18px;border-radius:10px">${w.open}</a>
</td></tr>
<tr><td style="padding:16px 28px 24px">
  <p style="margin:0 0 6px;font-size:12px;line-height:1.5;color:${C.soft}">${w.free}</p>
  <p style="margin:0;font-size:12px;line-height:1.5;color:${C.soft}">${w.why}</p>
  ${opts.replies ? `<p style="margin:6px 0 0;font-size:12px;line-height:1.5;color:${C.soft}">${w.replies}</p>` : ''}
</td></tr>
</table>
</td></tr></table>
</body></html>`;

  const text = [
    `MediCarol — ${w.tagline}`,
    `${opts.audience === 'counselor' ? w.introCounselor : w.intro} ${w.on} ${date}.`,
    w.ai,
    '',
    ...turns.flatMap((t) => [
      `${w.you}${t.at ? ` (${when(t.at, opts.lang, opts.timeZone, 'time')})` : ''}: ${t.q.trim() || w.photo}`,
      '',
      `${w.carol}: ${answerText(t.a)}`,
      ...((t.sources ?? []).length ? [`${w.sources}:`, ...(t.sources ?? []).map((s) => `  [${s.id.slice(1)}] ${s.title} — ${s.publisher}. ${s.url}`)] : []),
      '',
      '---',
      '',
    ]),
    `${w.help}: ${w.shiba} 1-800-722-4134 · ${w.medicare} 1-800-633-4227`,
    `${w.open}: ${opts.appUrl}`,
    '',
    w.free,
    w.why,
    ...(opts.replies ? [w.replies] : []),
  ].join('\n');
  return { subject, html, text };
}
