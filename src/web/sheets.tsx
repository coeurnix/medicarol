// Menu, My information, Privacy, and the printable summary.

import { plainCards } from '../shared/slides';
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { Audience, Lang, Profile, ProfileUpdate } from '../shared/types';
import { ApiError, emailTranscript, type EmailTurn } from './api';
import type { Strings } from './i18n';
import { Markdown } from './markdown';
import { infoItems } from './profile';
import { exportProfile, importProfile, type Settings, type StoredMessage } from './store';
import { downloadTranscript, transcriptText } from './transcript';

/**
 * Where a sheet or page sits in the menu's navigation stack. `back` returns to the screen it was opened from
 * (null at the top level); `closeAll` closes the menu entirely.
 */
export interface Nav { back: (() => void) | null; backLabel: string; backText: string; closeAll: () => void; covered?: boolean }
export const NavContext = createContext<Nav>({ back: null, backLabel: '', backText: '', closeAll: () => {} });

/**
 * Modal sheet built on <dialog>: focus is trapped while it is open. Sheets opened from another sheet
 * stack on top of it and show "← Back". Escape or tapping outside goes back one step; Close closes everything.
 */
export function Sheet(props: { title: string; closeLabel: string; onClose: () => void; children: ComponentChildren }) {
  const nav = useContext(NavContext);
  const ref = useRef<HTMLDialogElement>(null);
  // The app returns focus to the control that opened the sheet (see `openers` in app.tsx).
  useEffect(() => { ref.current?.showModal(); }, []);
  const id = `sheet-${props.title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <dialog ref={ref} class={`sheet${nav.covered ? ' covered' : ''}`} aria-labelledby={id} onClose={props.onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div class="sheet-inner">
        <div class={`sheet-head${nav.back ? ' has-back' : ''}`}>
          {nav.back && <button type="button" class="btn quiet back" aria-label={nav.backLabel} onClick={nav.back}>← {nav.backText}</button>}
          <h2 id={id}>{props.title}</h2>
          <button type="button" class="btn quiet" onClick={nav.back ? nav.closeAll : () => ref.current?.close()}>{props.closeLabel}</button>
        </div>
        {props.children}
      </div>
    </dialog>
  );
}

function Item(p: { label: string; hint: string; onClick: () => void }) {
  return <li><button type="button" onClick={p.onClick}><span>{p.label}</span><small>{p.hint}</small></button></li>;
}

export function MenuSheet(props: {
  t: Strings; settings: Settings; onSettings: (s: Partial<Settings>) => void; onClose: () => void;
  audience: Audience; onAudience: (a: Audience) => void;
  onInfo: () => void; onSummary: () => void; onTranscript: () => void; onEmail?: () => void; onNew: () => void; onForget: () => void; onPrivacy: () => void;
  onSoundCheck: () => void;
}) {
  const { t, settings: s } = props;
  const counselor = props.audience === 'counselor';
  return (
    <Sheet title={t.menuTitle} closeLabel={t.close} onClose={props.onClose}>
      <div class="setting wrap">
        <span id="audience-label">{t.audienceLabel}<br /><small>{t.switchAudienceNote}</small></span>
        <div class="segmented" role="group" aria-labelledby="audience-label">
          <button type="button" aria-pressed={!counselor} onClick={() => props.onAudience('self')}>{t.audienceSelf}</button>
          <button type="button" aria-pressed={counselor} onClick={() => props.onAudience('counselor')}>{t.audienceCounselor}</button>
        </div>
      </div>
      <div class="setting">
        <span id="size-label">{t.textSize}</span>
        <div class="stepper" role="group" aria-labelledby="size-label">
          <button type="button" class="icon-btn" aria-label={`${t.textSize} −`} disabled={s.size <= 1} onClick={() => props.onSettings({ size: s.size - 1 })}>A−</button>
          <span aria-live="polite" class="size-value">{s.size} / 5</span>
          <button type="button" class="icon-btn" aria-label={`${t.textSize} +`} disabled={s.size >= 5} onClick={() => props.onSettings({ size: s.size + 1 })}>A+</button>
        </div>
      </div>
      <div class="setting">
        <span id="lang-label">{t.language}</span>
        <div class="segmented" role="group" aria-labelledby="lang-label">
          <button type="button" lang="en" aria-pressed={s.lang === 'en'} onClick={() => props.onSettings({ lang: 'en' })}>English</button>
          <button type="button" lang="es" aria-pressed={s.lang === 'es'} onClick={() => props.onSettings({ lang: 'es' })}>Español</button>
        </div>
      </div>
      <label class="setting">
        <span>{t.sound}</span>
        <input type="checkbox" role="switch" checked={s.sound} onChange={(e) => props.onSettings({ sound: (e.target as HTMLInputElement).checked, soundSet: true })} />
      </label>
      <label class="setting">
        <span>{t.shared}<br /><small>{t.sharedHint}</small></span>
        <input type="checkbox" role="switch" checked={s.shared} onChange={(e) => props.onSettings({ shared: (e.target as HTMLInputElement).checked })} />
      </label>
      <ul class="menu-list">
        <Item label={counselor ? t.myInfoCounselor : t.myInfo} hint={counselor ? t.myInfoHintCounselor : t.myInfoHint} onClick={props.onInfo} />
        <Item label={t.transcript} hint={t.transcriptHint} onClick={props.onTranscript} />
        {props.onEmail && <Item label={t.emailMenu} hint={t.emailMenuHint} onClick={props.onEmail} />}
        <Item label={t.summary} hint={t.summaryHint} onClick={props.onSummary} />
        <Item label={counselor ? t.newClient : t.newConversation} hint={counselor ? t.newClientHint : t.newConversationHint} onClick={props.onNew} />
        <Item label={t.forget} hint={t.forgetHint} onClick={props.onForget} />
        <Item label={t.welcomeSound} hint={t.soundCheckHint} onClick={props.onSoundCheck} />
        <Item label={t.privacy} hint={t.privacyHint} onClick={props.onPrivacy} />
        <li><a class="menu-link" href="tel:+18007224134"><span>{t.humanHelp}</span><small>{t.humanHelpHint}</small></a></li>
      </ul>
    </Sheet>
  );
}

export function InfoSheet(props: { t: Strings; profile: Profile; counselor?: boolean; onRemove: (u: ProfileUpdate) => void; onReplace: (p: Profile) => void; onForget: () => void; onClose: () => void }) {
  const { t } = props;
  const items = infoItems(props.profile, t.labels);
  const [pass, setPass] = useState('');
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const sections = Object.entries(t.sections) as [string, string][];
  const save = async () => {
    const blob = await exportProfile(props.profile, pass || undefined);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `medicareguide-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const load = async (f: File | undefined) => {
    if (!f) return;
    try { props.onReplace(await importProfile(f, pass || undefined)); setMsg(t.loaded); } catch { setMsg(t.loadFailed); }
    if (fileRef.current) fileRef.current.value = '';
  };
  return (
    <Sheet title={props.counselor ? t.myInfoCounselor : t.infoTitle} closeLabel={t.close} onClose={props.onClose}>
      <p>{props.counselor ? t.infoIntroCounselor : t.infoIntro}</p>
      {sections.map(([key, title]) => {
        const rows = items.filter((r) => r.section === key);
        if (!rows.length) return null;
        return (
          <section key={key}>
            <h3>{title}</h3>
            <ul class="facts">
              {rows.map((r, i) => (
                <li key={i}>
                  <span>{r.label ? <><strong>{r.label}:</strong> </> : null}{r.text}</span>
                  <button type="button" class="btn quiet" aria-label={`${t.remove}: ${r.text}`} onClick={() => props.onRemove(r.remove)}>{t.remove}</button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {!items.length && <p class="empty">{t.nothingYet}</p>}
      <div class="stack">
        <label class="field">
          <span>{t.passphrase}</span>
          <input type="password" autocomplete="new-password" value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} aria-describedby="pass-help" />
          <small id="pass-help">{t.passphraseHelp}</small>
        </label>
        <button type="button" class="btn" onClick={save} disabled={!items.length}>{t.saveCopy}</button>
        <button type="button" class="btn" onClick={() => fileRef.current?.click()}>{t.loadCopy}</button>
        <input ref={fileRef} type="file" accept="application/json,.json" class="visually-hidden" tabIndex={-1} aria-hidden="true" onChange={(e) => load((e.target as HTMLInputElement).files?.[0])} />
        <p role="status">{msg}</p>
        <button type="button" class="btn danger" onClick={props.onForget}>{t.forgetAll}</button>
      </div>
    </Sheet>
  );
}

const PRIVACY: Record<Lang, string> = {
  en: `**MediCarol is free and independent.** It does not sell insurance, earn commissions, show ads, or sell information. Carol is an AI assistant, not a licensed agent or a government office. For free help from a trained person, call Oregon SHIBA at 1-800-722-4134. MediCarol is not connected with or endorsed by the U.S. government, the Centers for Medicare & Medicaid Services, or Oregon SHIBA.

**What happens to what you type or say.** To answer you, your question, the recent conversation, and the facts in "My information" are sent through MediCarol's server to OpenAI, the company that runs the AI model. Voice conversations send your voice to OpenAI too. MediCarol asks OpenAI not to store conversations for later use, but OpenAI may keep data for a limited time to monitor for abuse. Your information does not stay only on your device when Carol answers.

**What MediCarol keeps.** No accounts and no conversation records on our server. We keep anonymous daily usage counts (to prevent abuse) for two weeks. Our server logs do not include what you write. To keep automated programs from running up costs, Cloudflare Turnstile quietly checks that a real browser is visiting; it doesn't show ads or track you across sites.

**What stays on this device.** "My information" is saved in this browser, encrypted, so you don't have to repeat yourself. The conversation is kept only until you close this tab. You can review, change, save, load, or erase it any time from the menu. On a shared computer, turn on "I am using a shared or public computer".

**Please don't share** your Medicare number, Social Security number, or street address. Carol doesn't need them. If you tell Carol your name, it's saved in "My information" on this device (you can remove it there) and sent with your questions like the rest of the conversation.

**Checking a doctor's network.** When Carol checks whether a doctor is in a plan's network, MediCarol sends only the doctor's public provider number (NPI) and the plan's Medicare ID to that insurance company's public provider directory. Nothing about you is sent.

**If you email the conversation.** MediCarol sends one email to the address you enter, through Cloudflare's email service. No copy is kept in a mailbox, and MediCarol doesn't keep the address or the conversation; Cloudflare keeps a delivery record (such as the address and whether it arrived) for a limited time. If you reply to the email, your reply goes to the people who run MediCarol. Only Carol's answers from this visit, and the questions they answered, can be emailed.

**Counselors** helping someone else: "Client information" is never saved on the device, and "New client" clears it. A first name is enough; leave out Medicare and Social Security numbers.

**Where the information comes from.** Plan and drug information comes from public data published by CMS (the Medicare agency), Medicare.gov, Oregon SHIBA, the Oregon Health Authority, the National Library of Medicine (RxNorm), the national provider registry (NPPES), and the plans' own public provider directories. Each answer lists its sources. Always confirm important details with the plan or SHIBA before you decide.

Drug names come from RxNorm, publicly available data from the U.S. National Library of Medicine (NLM), National Institutes of Health, Department of Health and Human Services; NLM is not responsible for MediCarol and does not endorse or recommend it or any other product. CMS and NPPES data are public U.S. government data.

MediCarol is open-source software under the GNU AGPL license: anyone can [read and reuse its code on GitHub](https://github.com/coeurnix/medicarol). This tool provides general information, not legal, financial, or medical advice.`,
  es: `**MediCarol es gratuito e independiente.** No vende seguros, no cobra comisiones, no muestra anuncios ni vende información. Carol es una asistente de inteligencia artificial, no una agente con licencia ni una oficina del gobierno. Para ayuda gratuita de una persona capacitada, llame a SHIBA de Oregón al 1-800-722-4134. MediCarol no está afiliado ni respaldado por el gobierno de EE. UU., los Centros de Servicios de Medicare y Medicaid ni SHIBA de Oregón.

**Qué pasa con lo que escribe o dice.** Para responderle, su pregunta, la conversación reciente y los datos de "Mi información" se envían por el servidor de MediCarol a OpenAI, la empresa que opera el modelo de inteligencia artificial. Las conversaciones por voz también envían su voz a OpenAI. MediCarol le pide a OpenAI que no guarde las conversaciones para usarlas después, pero OpenAI puede conservar datos por un tiempo limitado para detectar abusos. Su información no se queda solo en su dispositivo cuando Carol responde.

**Qué guarda MediCarol.** No hay cuentas ni registros de conversaciones en nuestro servidor. Guardamos conteos diarios anónimos de uso (para prevenir abusos) por dos semanas. Los registros del servidor no incluyen lo que usted escribe. Para evitar que programas automáticos generen costos, Cloudflare Turnstile comprueba en silencio que la visita viene de un navegador real; no muestra anuncios ni le sigue en otros sitios.

**Qué se queda en este dispositivo.** "Mi información" se guarda cifrada en este navegador para que no tenga que repetirla. La conversación se guarda solo hasta que cierre esta pestaña. Puede revisarla, cambiarla, guardarla, cargarla o borrarla desde el menú. En una computadora compartida, active "Estoy usando una computadora compartida o pública".

**Por favor, no comparta** su número de Medicare, su número de Seguro Social ni su dirección. Carol no los necesita. Si le dice su nombre a Carol, se guarda en "Mi información" en este dispositivo (puede borrarlo ahí) y se envía con sus preguntas como el resto de la conversación.

**Verificar la red de un médico.** Cuando Carol verifica si un médico está en la red de un plan, MediCarol envía solo el número público del proveedor (NPI) y la identificación de Medicare del plan al directorio público de proveedores de esa aseguradora. No se envía nada sobre usted.

**Si envía la conversación por correo.** MediCarol envía un correo a la dirección que usted escriba, a través del servicio de correo de Cloudflare. No queda una copia en ningún buzón, y MediCarol no guarda la dirección ni la conversación; Cloudflare guarda un registro de entrega (por ejemplo, la dirección y si llegó) por un tiempo limitado. Si responde al correo, su respuesta llega a las personas que administran MediCarol. Solo se pueden enviar las respuestas de Carol de esta visita y las preguntas que respondieron.

**Consejeros** que ayudan a otra persona: la "Información del cliente" nunca se guarda en el dispositivo, y "Nuevo cliente" la borra. Basta con el nombre de pila; no incluya números de Medicare ni de Seguro Social.

**De dónde viene la información.** La información de planes y medicamentos viene de datos públicos de CMS (la agencia de Medicare), Medicare.gov, SHIBA de Oregón, la Autoridad de Salud de Oregón, la Biblioteca Nacional de Medicina (RxNorm), el registro nacional de proveedores (NPPES) y los directorios públicos de proveedores de los planes. Cada respuesta indica sus fuentes. Confirme siempre los detalles importantes con el plan o con SHIBA antes de decidir.

Los nombres de medicamentos vienen de RxNorm, datos públicos de la Biblioteca Nacional de Medicina (NLM) de los Institutos Nacionales de la Salud, Departamento de Salud y Servicios Humanos de EE. UU.; la NLM no es responsable de MediCarol y no lo respalda ni lo recomienda, ni a ningún otro producto. Los datos de CMS y NPPES son datos públicos del gobierno de EE. UU.

MediCarol es software de código abierto con licencia GNU AGPL: cualquier persona puede [ver y reutilizar su código en GitHub](https://github.com/coeurnix/medicarol). Esta herramienta ofrece información general, no asesoría legal, financiera ni médica.`,
};

// Shown when voice conversations use Gemini Live (VOICE_BACKEND=gemini, or chosen on the preview).
const PRIVACY_GEMINI: Record<Lang, string> = {
  en: `**Voice conversations use Google's Gemini.** When you talk with Carol, your voice, the conversation, and the facts in "My information" go through MediCarol's server to Google, whose Gemini model listens and answers out loud. Under Google's terms for paid use, this is not used to improve Google's products, but Google may keep it for a limited time to monitor for abuse. A written copy of the conversation still goes to OpenAI to check answers for missing points and to summarize long conversations. If Carol looks something up on the web, the search goes to Google Search, and the sources show it as a web search result.`,
  es: `**Las conversaciones por voz usan Gemini de Google.** Cuando habla con Carol, su voz, la conversación y los datos de "Mi información" pasan por el servidor de MediCarol a Google, cuyo modelo Gemini escucha y responde en voz alta. Según las condiciones de Google para el uso pagado, esto no se usa para mejorar los productos de Google, pero Google puede conservarlo por un tiempo limitado para detectar abusos. Una copia escrita de la conversación también va a OpenAI para revisar si faltan puntos en las respuestas y resumir las conversaciones largas. Si Carol busca algo en internet, la búsqueda va a Google Search, y las fuentes lo muestran como resultado de búsqueda web.`,
};

export function PrivacySheet(props: { t: Strings; lang: Lang; dataRelease?: string; voiceGemini?: boolean; onClose: () => void }) {
  return (
    <Sheet title={props.t.privacy} closeLabel={props.t.close} onClose={props.onClose}>
      <div class="prose"><Markdown text={PRIVACY[props.lang]} /></div>
      {props.voiceGemini && <div class="prose"><Markdown text={PRIVACY_GEMINI[props.lang]} /></div>}
      {props.dataRelease && <p class="meta"><small>Data: {props.dataRelease}</small></p>}
    </Sheet>
  );
}

/**
 * Share (system share sheet) and Copy as separate, explicit actions. Cancelling the share sheet ends the action:
 * nothing is copied. A status is announced only after the action succeeded.
 */
function ShareTools(props: { t: Strings; title: string; text: () => string; onStatus: (s: string) => void }) {
  const { t } = props;
  const canShare = typeof navigator.share === 'function';
  const canCopy = typeof navigator.clipboard?.writeText === 'function';
  const share = async () => {
    try { await navigator.share({ title: props.title, text: props.text() }); props.onStatus(t.shareDone); }
    catch (e) { if ((e as Error).name !== 'AbortError') props.onStatus(t.shareFailed); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(props.text()); props.onStatus(t.copied); }
    catch { props.onStatus(t.copyFailed); }
  };
  return (
    <>
      {canShare && <button type="button" class="btn" onClick={share}>{t.share}</button>}
      {canCopy && <button type="button" class="btn" onClick={copy}>{t.copy}</button>}
    </>
  );
}

export function SummaryView(props: { t: Strings; lang: Lang; profile: Profile; messages: StoredMessage[]; onBack: () => void }) {
  const { t } = props;
  const items = infoItems(props.profile, t.labels);
  const today = new Date().toLocaleDateString(props.lang === 'es' ? 'es-US' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const asText = () => [
    `${t.summaryTitle} — ${today}`, t.summaryIntro, '', `${t.summaryFacts}:`, ...items.map((r) => `- ${r.label ? `${r.label}: ` : ''}${r.text}`), '',
    `${t.summaryConversation}:`, ...props.messages.filter((m) => !m.error).map((m) => `${m.role === 'user' ? '>' : 'Carol:'} ${plainCards(m.text).replace(/<\/?(details|summary)>/g, '')}`),
  ].join('\n');
  const [status, setStatus] = useState('');
  const nav = useContext(NavContext);
  useEffect(() => { window.scrollTo(0, 0); document.getElementById('summary-title')?.focus({ preventScroll: true }); }, []);
  return (
    <main id="main" class="summary">
      <div class="msg-tools no-print">
        {nav.back
          ? <button type="button" class="btn quiet" aria-label={nav.backLabel} onClick={nav.back}>← {nav.backText}</button>
          : <button type="button" class="btn quiet" onClick={props.onBack}>← {t.close}</button>}
        <button type="button" class="btn primary" onClick={() => window.print()}>{t.print}</button>
        <ShareTools t={t} title={t.summaryTitle} text={asText} onStatus={setStatus} />
      </div>
      <p role="status" class="no-print">{status}</p>
      <p class="no-print copy-note">{t.copyNote}</p>
      <h2 id="summary-title" tabIndex={-1}>{t.summaryTitle}</h2>
      <p>{t.preparedOn} {today}. {t.summaryIntro}</p>
      <h3>{t.summaryFacts}</h3>
      {items.length ? <ul>{items.map((r, i) => <li key={i}>{r.label ? <strong>{r.label}: </strong> : null}{r.text}</li>)}</ul> : <p class="empty">{t.nothingYet}</p>}
      <h3>{t.summaryConversation}</h3>
      {props.messages.filter((m) => !m.error).map((m) => (
        <div key={m.id} class={`summary-turn ${m.role}`}>
          {m.role === 'user' ? <p><strong>{props.lang === 'es' ? 'Pregunté' : 'I asked'}:</strong> {m.text}</p> : (
            <div class="bubble"><Markdown text={m.text} slides open />
              {m.sources?.length ? <div class="sources"><strong>{t.sources}</strong><ol>{m.sources.map((s) => <li key={s.id}>{s.title} — {s.publisher}{s.date ? `, ${s.date}` : ''}. {s.url}</li>)}</ol></div> : null}
            </div>
          )}
        </div>
      ))}
      <p><small>MediCarol · SHIBA 1-800-722-4134 · 1-800-MEDICARE (1-800-633-4227)</small></p>
    </main>
  );
}

/** The whole conversation, to read, print, download, or share. */
export function TranscriptView(props: { t: Strings; lang: Lang; greeting: string; messages: StoredMessage[]; onBack: () => void; onEmail?: () => void }) {
  const { t, lang } = props;
  const [status, setStatus] = useState('');
  const text = () => transcriptText(props.messages, lang, props.greeting);
  const time = (m: StoredMessage) => (m.at ? new Date(m.at).toLocaleTimeString(lang === 'es' ? 'es-US' : 'en-US', { hour: 'numeric', minute: '2-digit' }) : '');
  const nav = useContext(NavContext);
  useEffect(() => { window.scrollTo(0, 0); document.getElementById('transcript-title')?.focus({ preventScroll: true }); }, []);
  return (
    <main id="main" class="summary transcript">
      <div class="msg-tools no-print">
        {nav.back
          ? <button type="button" class="btn quiet" aria-label={nav.backLabel} onClick={nav.back}>← {nav.backText}</button>
          : <button type="button" class="btn quiet" onClick={props.onBack}>← {t.close}</button>}
        <button type="button" class="btn primary" onClick={() => window.print()}>{t.print}</button>
        <button type="button" class="btn" onClick={() => { downloadTranscript(text(), lang); setStatus(t.downloaded); }}>{t.download}</button>
        {props.onEmail && <button type="button" class="btn" onClick={props.onEmail}>{t.emailMenu}</button>}
        <ShareTools t={t} title={t.transcriptTitle} text={text} onStatus={setStatus} />
      </div>
      <p role="status" class="no-print">{status}</p>
      <p class="no-print copy-note">{t.copyNote}</p>
      <h2 id="transcript-title" tabIndex={-1}>{t.transcriptTitle}</h2>
      <p>{t.transcriptIntro}</p>
      <ol class="transcript-list">
        <li class="carol"><h3>Carol</h3><div class="bubble"><Markdown text={props.greeting} /></div></li>
        {props.messages.filter((m) => !(m.error && !m.text)).map((m) => (
          <li key={m.id} class={m.role === 'user' ? 'user' : 'carol'}>
            <h3>{m.role === 'user' ? t.you : 'Carol'} {m.at && <small class="meta">{time(m)}</small>}</h3>
            {m.role === 'user' ? <p>{m.text}</p> : (
              <div class="bubble"><Markdown text={m.text} slides open />
                {m.sources?.length ? <div class="sources"><strong>{t.sources}</strong><ol>{m.sources.map((s) => <li key={s.id} value={Number(s.id.slice(1))}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> — {s.publisher}{s.year ? `, ${s.year}` : ''}</li>)}</ol></div> : null}
              </div>
            )}
          </li>
        ))}
      </ol>
      <p><small>MediCarol · SHIBA 1-800-722-4134 · 1-800-MEDICARE (1-800-633-4227)</small></p>
    </main>
  );
}

/** Before clearing anything, offer a copy of the conversation. */
export function ClearSheet(props: {
  t: Strings; lang: Lang; kind: 'new' | 'forget'; counselor?: boolean; greeting: string; messages: StoredMessage[];
  onView: () => void; onEmail?: () => void; onConfirm: () => void; onClose: () => void;
}) {
  const { t } = props;
  const [status, setStatus] = useState('');
  const has = props.messages.some((m) => m.role === 'user');
  const client = props.kind === 'new' && props.counselor;
  return (
    <Sheet title={client ? t.clearClientTitle : props.kind === 'new' ? t.clearNewTitle : t.clearForgetTitle} closeLabel={t.close} onClose={props.onClose}>
      <p>{client ? t.clearClientIntro : props.kind === 'new' ? t.clearNewIntro : t.clearForgetIntro}</p>
      {has && <p><strong>{t.clearAskCopy}</strong></p>}
      <div class="stack">
        {has && props.onEmail && <button type="button" class="btn" onClick={props.onEmail}>{t.emailOffer}</button>}
        {has && <button type="button" class="btn" onClick={() => { downloadTranscript(transcriptText(props.messages, props.lang, props.greeting), props.lang); setStatus(t.downloaded); }}>{t.download}</button>}
        {has && <button type="button" class="btn" onClick={props.onView}>{t.viewCopy}</button>}
        <p role="status">{status}</p>
        <button type="button" class="btn danger" onClick={props.onConfirm}>{client ? t.clearClientConfirm : props.kind === 'new' ? t.clearNewConfirm : t.clearForgetConfirm}</button>
        <button type="button" class="btn quiet" onClick={props.onClose}>{t.cancel}</button>
      </div>
    </Sheet>
  );
}

/** What /api/email can send: each signed exchange (question and answer). Carol's spoken small talk isn't signed. */
export function emailTurns(messages: StoredMessage[]): { turns: EmailTurn[]; omitted: number } {
  const turns: EmailTurn[] = [];
  let omitted = 0;
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.text.trim() || m.error) continue;
    if (m.sig && m.q !== undefined) turns.push({ q: m.q, a: m.text, at: m.at, sources: m.sources, sig: m.sig });
    else omitted++;
  }
  return { turns, omitted };
}

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;

/** Email the whole conversation to an address the person enters (sent by the Worker, see worker/email.ts). */
export function EmailSheet(props: { t: Strings; lang: Lang; audience: Audience; from: string; messages: StoredMessage[]; onClose: () => void }) {
  const { t } = props;
  const [to, setTo] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [msg, setMsg] = useState('');
  const { turns, omitted } = emailTurns(props.messages);
  const empty = !turns.length;
  const send = async (e: Event) => {
    e.preventDefault();
    const address = to.trim();
    if (!EMAIL.test(address)) { setState('error'); setMsg(t.emailInvalid); return; }
    setState('sending'); setMsg(t.emailSending);
    try {
      const r = await emailTranscript({ to: address, language: props.lang, audience: props.audience, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, turns });
      setState('sent'); setMsg(t.emailSent.replace('{to}', r.sent));
    } catch (err) {
      setState('error');
      const code = err instanceof ApiError ? err.code : '';
      setMsg(code === 'email_limit' || code === 'rate_limited' ? t.emailLimit : code === 'email_invalid' ? t.emailInvalid : t.emailFailed);
    }
  };
  return (
    <Sheet title={t.emailTitle} closeLabel={t.close} onClose={props.onClose}>
      <p>{t.emailIntro}</p>
      {empty ? <p class="empty">{t.emailNothing}</p> : (
        <form class="stack" onSubmit={send}>
          <label class="field">
            <span>{t.emailLabel}</span>
            <input type="email" autocomplete="email" inputMode="email" spellcheck={false} value={to} required
              aria-invalid={state === 'error' && msg === t.emailInvalid} aria-describedby="email-privacy"
              onInput={(e) => { setTo((e.target as HTMLInputElement).value); if (state !== 'sending') setState('idle'); }} />
          </label>
          <p id="email-privacy"><small>{t.emailPrivacy.replace('{from}', props.from)}</small></p>
          {omitted > 0 && <p><small>{t.emailLeftOut}</small></p>}
          <button type="submit" class="btn primary" disabled={state === 'sending'}>{state === 'sending' ? t.emailSending : t.emailSend}</button>
        </form>
      )}
      <p role="status" class={state === 'error' ? 'error-note' : undefined}>{state === 'idle' ? '' : msg}</p>
    </Sheet>
  );
}
