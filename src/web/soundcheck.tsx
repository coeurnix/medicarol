// Sound check: can the person hear Carol, and can Carol hear them? The two tests are separate panels so the
// welcome flow can show them one page at a time; the menu's "Check my microphone and speakers" sheet shows both.
// Explains fixes for common problems (blocked permission, no microphone, microphone in use, silent mode,
// Bluetooth) and keeps technical details a helper can read over the phone. Nothing is recorded or sent anywhere:
// the microphone test only measures loudness on the device.

import { useEffect, useRef, useState } from 'preact/hooks';
import { audioSessionType, audioStatus, openMicrophone, playTestSound, setAudioMode, unlockAudio } from './audio';
import type { Strings } from './i18n';
import { Markdown } from './markdown';
import { Sheet } from './sheets';

// Diagnostic notes, shared by both panels for this page visit.
const diag: Record<string, string> = {};
const note = (k: string, v: string) => { diag[k] = v; };

export function DiagDetails(props: { t: Strings }) {
  const [, redraw] = useState(0);
  const browser = navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 160);
  const text = Object.entries({ Browser: browser, ...diag }).map(([k, v]) => `${k}: ${v}`).join('\n');
  return (
    <details class="diag" onToggle={() => redraw((n) => n + 1)}>
      <summary>{props.t.soundDetails}</summary>
      <pre>{text}</pre>
    </details>
  );
}

const Tips = (p: { items: string[] }) => <ul class="tips">{p.items.map((x, i) => <li key={i}><Markdown text={x} /></li>)}</ul>;

export type SpeakerState = 'idle' | 'playing' | 'ask' | 'ok' | 'no';

export function SpeakerPanel(props: { t: Strings; onChange?: (s: SpeakerState) => void }) {
  const { t } = props;
  const [state, set] = useState<SpeakerState>('idle');
  const update = (s: SpeakerState) => { set(s); props.onChange?.(s); };
  const play = async () => {
    unlockAudio();
    update('playing');
    try { await playTestSound(); } catch (e) { note('Speaker error', (e as Error).name); }
    note('Audio', audioStatus());
    update('ask');
  };
  return (
    <div class="panel">
      <button type="button" class={state === 'idle' ? 'btn primary big' : 'btn'} disabled={state === 'playing'} onClick={play}>
        {state === 'playing' ? t.speakerPlaying : state === 'idle' ? t.speakerPlay : t.tryAgain}
      </button>
      {(state === 'ask' || state === 'no') && (
        <div role="group" aria-label={t.speakerAsk} class="ask">
          <p>{t.speakerAsk}</p>
          <div class="msg-tools">
            <button type="button" class="btn primary" onClick={() => { update('ok'); note('Heard test sound', 'yes'); }}>{t.yes}</button>
            <button type="button" class="btn" onClick={() => { update('no'); note('Heard test sound', 'no'); }}>{t.no}</button>
          </div>
        </div>
      )}
      {state === 'ok' && <p class="ok" role="status">✓ {t.speakerOk}</p>}
      {state === 'no' && <div role="status"><Tips items={t.speakerTips} /></div>}
    </div>
  );
}

export type MicState = 'idle' | 'starting' | 'listening' | 'ok' | 'silent' | 'denied' | 'none' | 'busy' | 'unsupported' | 'failed';

export function MicPanel(props: { t: Strings; onChange?: (s: MicState) => void }) {
  const { t } = props;
  const [state, set] = useState<MicState>('idle');
  const [level, setLevel] = useState(0);
  const [errorName, setErrorName] = useState('');
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;
  const update = (s: MicState | ((m: MicState) => MicState)) => set((prev) => {
    const next = typeof s === 'function' ? s(prev) : s;
    if (next !== prev) onChange.current?.(next);
    return next;
  });

  const test = async () => {
    stop.current();
    update('starting');
    // Ask for the microphone first, straight from the tap (no waiting before it), as Safari expects.
    let stream: MediaStream;
    try {
      stream = await openMicrophone();
    } catch (e) {
      const name = (e as Error).name;
      note('Mic error', `${name}: ${(e as Error).message}`.slice(0, 200));
      note('Secure page', String(window.isSecureContext));
      note('Audio session', audioSessionType());
      setErrorName(name);
      update(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'none'
          : name === 'NotReadableError' || name === 'AbortError' ? 'busy'
            : name === 'NoMediaDevices' ? 'unsupported' : 'failed');
      return;
    }
    note('Audio session', audioSessionType());
    try {
      const perm = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
      if (perm) note('Mic permission', perm.state);
    } catch { /* not supported by this browser */ }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      note('Microphones', String(devices.filter((d) => d.kind === 'audioinput').length));
    } catch { /* ignore */ }
    const ac = new AudioContext();
    const analyser = ac.createAnalyser();
    analyser.fftSize = 1024;
    ac.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let heardMs = 0;
    let last = performance.now();
    const started = last;
    let raf = 0;
    let done = false;
    update('listening');
    const tick = () => {
      const now = performance.now();
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const l = Math.min(1, Math.sqrt(sum / buf.length) * 6);
      setLevel(l);
      if (l > 0.08) heardMs += now - last;
      last = now;
      if (!done && heardMs > 350) { done = true; update('ok'); note('Heard voice', 'yes'); }
      else if (!done && now - started > 7000) update((m) => (m === 'listening' ? 'silent' : m));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    stop.current = () => {
      cancelAnimationFrame(raf);
      for (const tr of stream.getTracks()) tr.stop();
      void ac.close().catch(() => {});
      setAudioMode('playback');
      stop.current = () => {};
    };
  };

  const problem = { denied: t.micDenied, none: t.micNone, busy: t.micBusy, unsupported: t.micUnsupported, failed: t.micFailed.replace('{error}', errorName) } as Record<string, string>;
  return (
    <div class="panel">
      {(state === 'idle' || state === 'starting') && (
        <button type="button" class="btn primary big" disabled={state === 'starting'} onClick={test}>{t.micTest}</button>
      )}
      {(state === 'listening' || state === 'ok' || state === 'silent') && (
        <div class="mic-meter">
          <p>{t.micListening}</p>
          <meter min={0} max={1} low={0.08} high={0.7} optimum={0.4} value={level} aria-label={t.micLevel} />
          <div class="meter-bar" aria-hidden="true"><span style={{ width: `${Math.round(level * 100)}%` }} /></div>
        </div>
      )}
      {state === 'ok' && <p class="ok" role="status">✓ {t.micOk}</p>}
      {state === 'silent' && <p role="status" class="warn">{t.micSilent}</p>}
      {problem[state] && (
        <div role="alert" class="warn">
          <p><strong>{problem[state]}</strong></p>
          {state === 'denied' && <Tips items={t.micDeniedSteps} />}
          <button type="button" class="btn" onClick={test}>{t.tryAgain}</button>
        </div>
      )}
    </div>
  );
}

/** The menu's sound check: both tests on one sheet. */
export function SoundCheck(props: { t: Strings; onClose: () => void }) {
  const { t } = props;
  return (
    <Sheet title={t.soundTitle} closeLabel={t.close} onClose={props.onClose}>
      <p>{t.soundIntro}</p>
      <section class="sound-step"><h3>{t.speakerHeading}</h3><SpeakerPanel t={t} /></section>
      <section class="sound-step"><h3>{t.micHeading}</h3><MicPanel t={t} /></section>
      <div class="stack"><button type="button" class="btn primary" onClick={props.onClose}>{t.done}</button></div>
      <DiagDetails t={t} />
    </Sheet>
  );
}
