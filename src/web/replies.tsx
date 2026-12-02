// Tap-to-answer replies under Carol's answer. Most send right away; some open a small input first
// (ZIP code, an amount, "Something else…", a list of medicines, or several choices), with a way back.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Lang, QuickReply } from '../shared/types';
import type { Strings } from './i18n';

const INPUT_KINDS = new Set(['text', 'zip', 'number', 'money', 'list', 'multi']);

export function isInputReply(r: QuickReply): boolean {
  return INPUT_KINDS.has(r.kind);
}

/** What a reply sends, given the value entered (if any). */
export function composeReply(r: QuickReply, value: string, lang: Lang): string {
  if (!isInputReply(r)) return r.message ?? r.label;
  let v = value.trim();
  if (r.kind === 'list') v = v.split(/\n+/).map((l) => l.trim()).filter(Boolean).join('; ');
  if (r.kind === 'money' && /^\d[\d,]*(\.\d+)?$/.test(v)) v = `$${v}`;
  const fallback: Record<string, string> = lang === 'es'
    ? { zip: 'Mi código postal es {value}.', list: 'Mis medicamentos son: {value}', multi: '{value}' }
    : { zip: 'My ZIP code is {value}.', list: 'My medicines are: {value}', multi: '{value}' };
  const template = r.message ?? fallback[r.kind] ?? `${r.label}: {value}`;
  return template.includes('{value}') ? template.replace('{value}', v) : `${template} ${v}`;
}

export function QuickReplies(props: { replies: QuickReply[]; t: Strings; lang: Lang; onSend: (text: string, reply: QuickReply) => void; onEmail?: () => void; label: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const chipRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const returnTo = useRef<number | null>(null);
  useEffect(() => { setOpen(null); }, [props.replies]);
  useEffect(() => {
    if (open === null && returnTo.current !== null) { chipRefs.current[returnTo.current]?.focus(); returnTo.current = null; }
  }, [open]);

  const r = open !== null ? props.replies[open] : null;
  if (r) {
    return <ReplyForm reply={r} t={props.t} lang={props.lang} onBack={() => { returnTo.current = open; setOpen(null); }}
      onSubmit={(value) => props.onSend(composeReply(r, value, props.lang), r)} />;
  }
  // An "Email me this conversation" reply opens the email form (it sends nothing to Carol); hidden when email is off.
  const shown = props.replies.filter((c) => c.kind !== 'email' || props.onEmail);
  return (
    <div class="suggestions" role="group" aria-label={props.label}>
      {shown.map((c, i) => (
        <button key={`${i}-${c.label}`} ref={(el) => { chipRefs.current[props.replies.indexOf(c)] = el; }} type="button" class={`chip${isInputReply(c) || c.kind === 'email' ? ' opens' : ''}`}
          onClick={() => (c.kind === 'email' ? props.onEmail?.() : isInputReply(c) ? setOpen(props.replies.indexOf(c)) : props.onSend(composeReply(c, '', props.lang), c))}>
          {c.label}{isInputReply(c) || c.kind === 'email' ? <span aria-hidden="true">…</span> : null}
        </button>
      ))}
    </div>
  );
}

function ReplyForm(props: { reply: QuickReply; t: Strings; lang: Lang; onBack: () => void; onSubmit: (value: string) => void }) {
  const { reply: r, t } = props;
  const [value, setValue] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const groupRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (r.kind === 'multi') groupRef.current?.querySelector('input')?.focus();
    else inputRef.current?.focus();
  }, []);
  const label = r.prompt ?? r.label;
  const submit = (e: Event) => {
    e.preventDefault();
    if (r.kind === 'multi') {
      if (!picked.length) { setError(t.replyPickOne); return; }
      props.onSubmit(picked.join(', '));
      return;
    }
    const v = value.trim();
    if (!v) { setError(t.replyEmpty); return; }
    if (r.kind === 'zip' && !/^\d{5}$/.test(v)) { setError(t.zipInvalid); return; }
    if ((r.kind === 'number' || r.kind === 'money') && !/^\$?\s*\d[\d,]*(\.\d+)?$/.test(v)) { setError(t.numberInvalid); return; }
    props.onSubmit(r.kind === 'money' ? v.replace(/^\$\s*/, '') : v);
  };
  const errId = 'reply-error';
  const common = {
    id: 'reply-input', value, 'aria-invalid': !!error, 'aria-describedby': error ? errId : undefined,
    onInput: (e: Event) => { setValue((e.target as HTMLInputElement).value); setError(''); },
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Escape') props.onBack(); },
  };
  return (
    <form class="reply-form" onSubmit={submit} aria-label={label}>
      {r.kind === 'multi' ? (
        <fieldset ref={groupRef} aria-describedby={error ? errId : undefined} onKeyDown={(e) => { if (e.key === 'Escape') props.onBack(); }}>
          <legend>{label}</legend>
          {(r.options ?? []).map((o) => (
            <label key={o} class="check">
              <input type="checkbox" checked={picked.includes(o)} onChange={(e) => { setError(''); setPicked((p) => ((e.target as HTMLInputElement).checked ? [...p, o] : p.filter((x) => x !== o))); }} />
              <span>{o}</span>
            </label>
          ))}
        </fieldset>
      ) : (
        <label class="field" for="reply-input">
          <span>{label}</span>
          {r.kind === 'list'
            ? <textarea ref={inputRef} rows={4} {...common} />
            : (
              <span class={r.kind === 'money' ? 'money' : undefined}>
                <input ref={inputRef} {...common}
                  type="text"
                  inputMode={r.kind === 'zip' || r.kind === 'number' ? 'numeric' : r.kind === 'money' ? 'decimal' : 'text'}
                  autocomplete={r.kind === 'zip' ? 'postal-code' : 'off'}
                  maxLength={r.kind === 'zip' ? 5 : 300}
                  enterkeyhint="send" />
              </span>
            )}
        </label>
      )}
      {error && <p id={errId} class="error-note" role="alert">{error}</p>}
      <div class="msg-tools">
        <button type="submit" class="btn primary">{t.send}</button>
        <button type="button" class="btn quiet" onClick={props.onBack}>{t.replyBack}</button>
      </div>
    </form>
  );
}
