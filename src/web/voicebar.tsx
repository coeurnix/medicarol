// Talking with Carol: the conversation stays on screen (Carol's words appear as she says them, see app.tsx), and
// this bar replaces the typing box: what Carol is doing, what she is hearing, and the End and Mute buttons.

import { useEffect, useRef } from 'preact/hooks';
import type { Strings } from './i18n';
import type { VoiceState } from './voice';

export function VoiceBar(props: {
  t: Strings; state: VoiceState; userCaption: string; muted: boolean; onMute: () => void; onEnd: () => void; onStop: () => void;
}) {
  const { t, state } = props;
  const status = { starting: t.voiceStarting, listening: t.voiceListening, thinking: t.voiceThinking, speaking: t.voiceSpeaking, ended: '' }[state];
  // Move focus here when the conversation starts, so keyboard and screen-reader users land on the controls.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return (
    <section class="voice-bar" aria-labelledby="voice-title">
      <h2 id="voice-title" class="visually-hidden" tabIndex={-1} ref={heading}>{t.talk}</h2>
      <div class="voice-status" role="status">
        <span class={`pulse ${state}`} aria-hidden="true" />
        <span>{status}</span>
      </div>
      {state === 'listening' && props.userCaption && (
        <p class="voice-heard" aria-live="off"><strong>{t.you}:</strong> {props.userCaption}</p>
      )}
      <div class="voice-controls">
        <button type="button" class="btn danger" aria-label={t.voiceEnd} onClick={props.onEnd}>{t.stageEnd}</button>
        {state === 'speaking' && <button type="button" class="btn quiet" onClick={props.onStop}>{t.stopTalking}</button>}
        <button type="button" class="btn quiet" aria-pressed={props.muted} aria-label={props.muted ? t.voiceUnmute : t.voiceMute} onClick={props.onMute}>
          {props.muted ? t.stageUnmute : t.stageMute}
        </button>
      </div>
    </section>
  );
}
