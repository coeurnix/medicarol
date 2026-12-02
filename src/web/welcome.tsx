// First screens of each visit, one idea per page: hello, who the help is for, a few things to know, talk or type, and (for talking)
// a two-page sound check. Every page has Back. The tap on Talk or Type also unlocks audio for Carol's voice.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { Audience, Lang } from '../shared/types';
import { unlockAudio } from './audio';
import type { Strings } from './i18n';
import { Markdown } from './markdown';
import { DiagDetails, MicPanel, type MicState, SpeakerPanel, type SpeakerState } from './soundcheck';

type Step = 'hello' | 'who' | 'know' | 'how' | 'hear' | 'mic';
const ORDER: Step[] = ['hello', 'who', 'know', 'how', 'hear', 'mic'];

export function Welcome(props: {
  t: Strings; lang: Lang; preview: boolean; audience?: Audience;
  onAudience: (a: Audience) => void;
  onLang: () => void; onTalk: () => void; onType: () => void; onPrivacy: () => void;
}) {
  const { t } = props;
  const [step, setStep] = useState<Step>('hello');
  const [speaker, setSpeaker] = useState<SpeakerState>('idle');
  const [mic, setMic] = useState<MicState>('idle');
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);

  // New page: start at the top and move focus to its heading (screen readers announce it).
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    window.scrollTo(0, 0);
    heading.current?.focus();
  }, [step]);

  const back = () => setStep(ORDER[Math.max(0, ORDER.indexOf(step) - 1)]!);
  const type = () => { unlockAudio(); props.onType(); };
  const index = ORDER.indexOf(step);
  const dots = index < 4 ? { n: index + 1, total: 4 } : { n: index - 3, total: 2 };

  return (
    <div class="app welcome-page">
      <div class="welcome-top">
        {step !== 'hello' && <button type="button" class="btn quiet" onClick={back}>← {t.back}</button>}
        <span class="spacer" />
        <button type="button" class="btn quiet" lang={props.lang === 'en' ? 'es' : 'en'} aria-label={t.langSwitchLabel} onClick={props.onLang}>{t.langSwitch}</button>
      </div>
      <main id="main" class={`welcome step-${step}`}>
        <p class="progress-dots" role="img" aria-label={t.stepOf.replace('{n}', String(dots.n)).replace('{total}', String(dots.total))}>
          {Array.from({ length: dots.total }, (_, i) => <span key={i} class={i < dots.n ? 'on' : ''} />)}
        </p>

        {step === 'hello' && (
          <>
            <img class="welcome-art" src="/welcome-oregon.svg" width="480" height="208" alt="" />
            <h1 ref={heading} tabIndex={-1}>{t.appName}<span class="visually-hidden">: </span><span class="sub">{t.tagline}</span></h1>
            {props.preview && <p class="banner" role="note">{t.previewBanner}</p>}
            <div class="lead"><Markdown text={t.welcomeHello} /></div>
            <div class="actions"><button type="button" class="btn primary big" onClick={() => setStep('who')}>{t.getStarted}</button></div>
          </>
        )}

        {step === 'who' && (
          <>
            <h1 ref={heading} tabIndex={-1}>{t.whoTitle}</h1>
            <div class="choices">
              <button type="button" class="choice" aria-pressed={props.audience === 'self'} onClick={() => { props.onAudience('self'); setStep('know'); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4 0-8 2-8 5v2h16v-2c0-3-4-5-8-5z" /></svg>
                <span><strong>{t.whoSelf}</strong><small>{t.whoSelfHint}</small></span>
              </button>
              <button type="button" class="choice" aria-pressed={props.audience === 'counselor'} onClick={() => { props.onAudience('counselor'); setStep('know'); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zm7.5 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.5 13C5.4 13 2 14.6 2 17v2h13v-2c0-2.4-3.4-4-6.5-4zm7.5 0c-.5 0-1 0-1.5.1 1.5.9 2.5 2.2 2.5 3.9v2h5v-2c0-2.2-3.1-4-6-4z" /></svg>
                <span><strong>{t.whoCounselor}</strong><small>{t.whoCounselorHint}</small></span>
              </button>
            </div>
          </>
        )}

        {step === 'know' && (
          <>
            <h1 ref={heading} tabIndex={-1}>{t.knowTitle}</h1>
            <ul class="points">{t.knowPoints.map((p, i) => <li key={i}><Markdown text={p} /></li>)}</ul>
            <div class="actions"><button type="button" class="btn primary big" onClick={() => setStep('how')}>{t.next}</button></div>
            <p class="welcome-links"><button type="button" class="linklike" onClick={props.onPrivacy}>{t.privacy}</button></p>
          </>
        )}

        {step === 'how' && (
          <>
            <h1 ref={heading} tabIndex={-1}>{t.welcomeChoose}</h1>
            <div class="choices">
              <button type="button" class="choice" onClick={() => { unlockAudio(); setStep('hear'); }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z" /></svg>
                <span><strong>{t.chooseTalk}</strong><small>{t.chooseTalkHint}</small></span>
              </button>
              <button type="button" class="choice" onClick={type}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20 5H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zM11 8h2v2h-2zm0 3h2v2h-2zM8 8h2v2H8zm0 3h2v2H8zM5 11h2v2H5zm0-3h2v2H5zm11 7H8v-2h8zm0-4h-2v-2h2zm0-3h-2V8h2zm3 3h-2v-2h2zm0-3h-2V8h2z" /></svg>
                <span><strong>{t.chooseType}</strong><small>{t.chooseTypeHint}</small></span>
              </button>
            </div>
            <div class="switch-note"><Markdown text={t.welcomeSwitch} /></div>
          </>
        )}

        {step === 'hear' && (
          <>
            <h1 ref={heading} tabIndex={-1}>{t.hearTitle}</h1>
            <p>{t.hearIntro}</p>
            <SpeakerPanel t={t} onChange={setSpeaker} />
            <div class="actions">
              {speaker === 'ok'
                ? <button type="button" class="btn primary big" onClick={() => setStep('mic')}>{t.next}</button>
                : <button type="button" class="btn quiet" onClick={() => setStep('mic')}>{t.skipStep}</button>}
            </div>
            <DiagDetails t={t} />
          </>
        )}

        {step === 'mic' && (
          <>
            <h1 ref={heading} tabIndex={-1}>{t.micTitle}</h1>
            <div class="lead"><Markdown text={t.micIntro} /></div>
            <MicPanel t={t} onChange={setMic} />
            <div class="actions">
              {(mic === 'ok' || mic === 'silent') && <button type="button" class="btn primary big" onClick={props.onTalk}>{t.startTalking}</button>}
              <button type="button" class="btn quiet" onClick={type}>{t.typeInstead}</button>
            </div>
            <DiagDetails t={t} />
          </>
        )}
      </main>
    </div>
  );
}
