// Voice conversations with GPT-Live over WebRTC.
// GPT-Live listens and speaks. When it delegates (session.delegation.created), the browser sends what the person
// said to the same counseling agent used for typed chat, shows the written answer, and asks GPT-Live to read the
// main part exactly. So spoken and written answers come from one source.

import { speechUnits } from '../shared/slides';
import { voicedLength, voicedWeight } from '../shared/speech';
import type { Audience, Lang } from '../shared/types';
import { ApiError, reportVoiceUsage, startVoiceSession } from './api';
import { openMicrophone, playTestSound, setAudioMode } from './audio';

export type VoiceState = 'starting' | 'listening' | 'thinking' | 'speaking' | 'ended';

export interface VoiceCallbacks {
  onState: (s: VoiceState) => void;
  /** What the person is saying, or what Carol has said so far (paced to her voice). For Carol: which utterance,
   *  and whether it is the written answer being read or a filler while the answer is prepared. */
  onCaption: (who: 'user' | 'carol', text: string, info?: { utterance: number; reading: boolean; filler: boolean }) => void;
  /** Run the counselor for what the person said. Resolve with Carol's written answer (Markdown); onText gets the
   *  answer so far as it streams, so Carol can start reading the first step early. */
  delegate: (text: string, onText: (soFar: string, final?: boolean) => void) => Promise<string>;
  onError: (kind: VoiceError) => void;
  /** Quiet for a while: warn that the conversation will end soon (true), or clear the warning (false). */
  onQuiet?: (warn: boolean) => void;
  /** The session ended by itself, and why. */
  onAutoEnd?: (reason: AutoEndReason) => void;
}

export type AutoEndReason = 'quiet' | 'limit' | 'hidden';
export type VoiceError = 'mic' | 'unavailable' | 'budget' | 'busy';

const MAX_SAY_CHARS = 1600; // stays within the 500-token append limit

// GPT-Live bills every connected second. The server closes a session after `idle_timeout_s` (60 s) without
// speech (observed: session.closed, reason "close_requested"). The browser warns before that, explains the
// hang-up afterwards, and adds limits the server doesn't have: a session cap, and leaving the page.
const QUIET_WARN_S = 40;        // no speech from either side: show a warning and play a chime
const QUIET_END_S = 65;         // backstop in case the server keeps a quiet session open
const MAX_SESSION_S = 20 * 60;  // hard cap per session; starting again is one tap

// Pacing the slide show to Carol's voice. GPT-Live's text transcript arrives ahead of its audio, so words are
// revealed by how long her voice has actually been audible (measured from the incoming audio), at her speaking
// rate in voiced syllables per second. The rate is learned from each finished answer.
let learnedRate = 6.3;           // measured: GPT-Live's English answers ran at 5.9–6.4
const LOUD = 0.008;             // RMS level that counts as audible speech

/** Where Carol is in the answer she is reading: the spoken step, and how far through it (0–1). */
export interface ReadingProgress { step: number; progress: number }

/**
 * The answer Carol is reading: where each spoken step ends (voiced length), what was sent to GPT-Live (it can arrive
 * in two parts: the first step early, the rest when the answer is complete), and the utterances reading it.
 */
interface Reading {
  ends: number[]; total: number; textLen: number; final: boolean; stopped: boolean;
  utter: Utterance | null; voicedBase: number; heardBase: number;
  /** Steps sent early that the finished answer no longer has (Sol replaced a preamble): not on screen. */
  offset: number;
}

interface Utterance { n: number; text: string; voiced: number; quietMs: number; shown: number; finished: boolean; filler: boolean }
let utterances = 0;

/** How many whole words of a transcript have been spoken after `voiced` seconds of audible speech. */
function wordsSpoken(text: string, voiced: number, finished: boolean): number {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const complete = finished || /\s$/.test(text) ? words.length : Math.max(0, words.length - 1);
  const pos = voiced * learnedRate;
  let at = 0;
  for (let i = 0; i < complete; i++) {
    if (at > pos) return i;        // a word appears as Carol starts saying it
    at += voicedWeight(words[i]!);
  }
  return complete;
}

export class VoiceSession {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private audio: HTMLAudioElement | null = null;
  private started = 0;
  private userText = '';
  private pending = 0;
  private state: VoiceState = 'starting';
  private seq = 0;
  private lastActivity = 0;
  /** What Carol is saying now: its transcript, and how long her voice has been audible while saying it. */
  private utter: Utterance | null = null;
  /** The answer being read: where each spoken step ends (voiced length), and the utterance reading it. */
  private reading: Reading | null = null;
  private errors = 0;             // error events from GPT-Live (reported as a count, for diagnostics)
  private outputMuted = false;    // "Stop talking": Carol's audio is silenced until the person speaks
  private lastDelta = 0;
  private lastInput = 0;
  private answered = false;   // Carol responded (spoke or delegated) since the person's last words
  private nudged = false;
  private outCtx: AudioContext | null = null;
  private outAnalyser: AnalyserNode | null = null;
  private outBuf: Float32Array<ArrayBuffer> | null = null;
  private pace: ReturnType<typeof setInterval> | null = null;
  private warned = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  // No background use: leaving the page (phone locked, other app or tab) hangs up right away.
  private readonly onVisibility = () => { if (document.hidden && this.state !== 'ended') this.autoEnd('hidden'); };

  constructor(private lang: Lang, private cb: VoiceCallbacks, private audience: Audience = 'self') {}

  async start(): Promise<void> {
    this.set('starting');
    // Created during the tap that started the conversation, so mobile browsers let it run.
    try { this.outCtx = new AudioContext(); void this.outCtx.resume(); } catch { this.outCtx = null; }
    // Keep the audio clock running (iOS suspends it when the audio route changes, e.g. headphones or hearing aids).
    const resume = () => { if (this.outCtx?.state === 'suspended' && this.state !== 'ended') void this.outCtx.resume().catch(() => {}); };
    this.outCtx?.addEventListener('statechange', resume);
    navigator.mediaDevices?.addEventListener?.('devicechange', resume);
    try {
      this.mic = await openMicrophone();
    } catch {
      this.cb.onError('mic');
      this.end(false);
      return;
    }
    try {
      const pc = new RTCPeerConnection();
      this.pc = pc;
      this.audio = new Audio();
      this.audio.autoplay = true;
      pc.ontrack = (e) => {
        const stream = e.streams[0] ?? null;
        if (this.audio) this.audio.srcObject = stream;
        if (stream && this.outCtx && !this.outAnalyser) {
          try {
            const an = this.outCtx.createAnalyser();
            an.fftSize = 1024;
            this.outCtx.createMediaStreamSource(stream).connect(an);
            this.outAnalyser = an;
            this.outBuf = new Float32Array(an.fftSize);
          } catch { /* no level measurement: fall back to transcript timing */ }
        }
      };
      for (const t of this.mic.getTracks()) pc.addTrack(t, this.mic);
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;
      dc.onmessage = (m) => this.onEvent(m.data as string);
      dc.onopen = () => {
        this.started = Date.now();
        this.lastActivity = this.started;
        this.timer = setInterval(() => this.watch(), 1000);
        this.pace = setInterval(() => this.paceTick(50), 50);
        document.addEventListener('visibilitychange', this.onVisibility);
        window.addEventListener('pagehide', this.onVisibility);
        this.set('listening');
      };
      dc.onclose = () => {
        // Closed by the server. If it was quiet, that's the idle timeout: say so.
        if (this.state === 'ended') return;
        const quiet = (Date.now() - this.lastActivity) / 1000;
        this.end(true);
        if (this.started && quiet >= 20) this.cb.onAutoEnd?.('quiet');
      };
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.end(true); };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answer = await startVoiceSession(offer.sdp!, this.lang, this.audience);
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : '';
      this.cb.onError(code.startsWith('budget') ? 'budget' : code === 'voice_busy' ? 'busy' : 'unavailable');
      this.end(false);
    }
  }

  /** "Stop talking": silence Carol now and show the rest of the answer. She can be heard again once the person speaks. */
  stopSpeaking(): void {
    this.outputMuted = true;
    if (this.audio) this.audio.muted = true;
    if (this.reading) this.reading.stopped = true;
    if (this.pending === 0) this.set('listening');
  }

  private unmuteOutput(): void {
    if (!this.outputMuted) return;
    this.outputMuted = false;
    if (this.audio) this.audio.muted = false;
  }

  setMuted(muted: boolean): void {
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !muted;
  }

  /** Every 50 ms: measure Carol's audible speech, and reveal her words as she says them. */
  private paceTick(ms: number): void {
    const u = this.utter;
    if (!u || u.finished) return;
    let loud: boolean;
    if (this.outAnalyser && this.outBuf && this.outCtx?.state === 'running') {
      this.outAnalyser.getFloatTimeDomainData(this.outBuf);
      let sum = 0;
      for (const v of this.outBuf) sum += v * v;
      loud = Math.sqrt(sum / this.outBuf.length) > LOUD;
    } else {
      loud = Date.now() - this.lastDelta < 1500;   // no level measurement: follow the transcript
    }
    if (loud) { u.voiced += ms / 1000; u.quietMs = 0; this.lastActivity = Date.now(); } else u.quietMs += ms;
    // Finished: no more transcript, and her voice has been quiet for a moment.
    if (u.quietMs > 1200 && Date.now() - this.lastDelta > 1200) {
      u.finished = true;
      const len = voicedLength(u.text);
      if (u.voiced > 2 && len > 10) learnedRate = Math.min(8, Math.max(2.5, 0.4 * learnedRate + 0.6 * (len / u.voiced)));
      if (this.pending === 0 && this.state === 'speaking' && !this.readingOn()) this.set('listening');
    }
    const n = wordsSpoken(u.text, u.voiced, u.finished);
    if (n !== u.shown && !this.outputMuted) {
      u.shown = n;
      this.cb.onCaption('carol', u.text.trim().split(/\s+/).slice(0, n).join(' '), { utterance: u.n, reading: this.reading?.utter === u, filler: u.filler });
    }
  }

  /** Where Carol is in the answer she is reading (null before she starts reading it). */
  progress(): ReadingProgress | null {
    const r = this.reading;
    const u = r?.utter;
    if (!r || !u) return null;
    const heard = r.heardBase + u.text.length;
    const complete = r.stopped || (r.final && u.finished && heard >= r.textLen * 0.85);
    let pos = r.total;
    if (!complete) {
      pos = Math.min((r.voicedBase + u.voiced) * learnedRate, r.total);
      pos = Math.min(pos, (heard / Math.max(1, r.textLen)) * r.total);   // never ahead of what she said
    }
    let i = r.ends.findIndex((e) => e > pos);
    let progress = 1;
    if (i < 0) i = r.ends.length - 1;
    else { const start = i ? r.ends[i - 1]! : 0; progress = (pos - start) / Math.max(0.001, r.ends[i]! - start); }
    if (i < r.offset) return null;   // still saying a replaced preamble, which isn't on screen
    return { step: i - r.offset, progress };
  }

  /** Carol is (or is about to be) reading an answer. */
  private readingOn(): boolean {
    const r = this.reading;
    return !!r && !r.stopped && !(r.final && r.utter?.finished && r.heardBase + r.utter.text.length >= r.textLen * 0.85);
  }

  /** Once a second: hang up a session nobody is using (budgets are charged on the server, see worker/monitor.ts). */
  private watch(): void {
    const now = Date.now();
    // Observed: a short reply ("Sure") to a question in Carol's answer got no response at all. If the person
    // finished speaking 5 s ago and Carol has neither spoken nor delegated, remind GPT-Live to pass it on.
    if (!this.answered && !this.nudged && this.pending === 0 && this.userText.trim() && now - this.lastInput > 5000) {
      this.nudged = true;
      this.send({ type: 'session.instructions.append', delegation_id: null, content: `The person just said: "${this.userText.trim().replace(/["<>]/g, '').slice(0, 300)}". It answers the last question in Carol's answer. Delegate it to the backend now, with that context.` });
    }
    if (this.pending > 0) this.lastActivity = now;   // waiting for Carol's answer counts as activity
    const quiet = (now - this.lastActivity) / 1000;
    if (quiet >= QUIET_END_S) return this.autoEnd('quiet');
    if (quiet >= QUIET_WARN_S && !this.warned) {
      this.warned = true;
      this.cb.onQuiet?.(true);
      void playTestSound().catch(() => {});
    }
    if ((now - this.started) / 1000 >= MAX_SESSION_S) return this.autoEnd('limit');
  }

  private activity(): void {
    this.lastActivity = Date.now();
    if (this.warned) { this.warned = false; this.cb.onQuiet?.(false); }
  }

  private autoEnd(reason: AutoEndReason): void {
    this.endReason = reason;
    this.end(true);
    this.cb.onAutoEnd?.(reason);
  }

  private endReason = 'user';

  end(report = true): void {
    if (this.state === 'ended') return;
    // Diagnostics only (counts, no content): how long, how it ended, how many errors GPT-Live reported.
    if (report && this.started) reportVoiceUsage({ seconds: Math.round((Date.now() - this.started) / 1000), errors: this.errors, reason: this.endReason });
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.pace) clearInterval(this.pace);
    this.pace = null;
    void this.outCtx?.close().catch(() => {});
    this.outCtx = null; this.outAnalyser = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('pagehide', this.onVisibility);
    try { this.send({ type: 'session.close' }); } catch { /* channel closed */ }
    this.dc?.close();
    this.pc?.close();
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    setAudioMode('playback');
    if (this.audio) { this.audio.srcObject = null; }
    this.pc = null; this.dc = null; this.mic = null; this.audio = null;
    this.set('ended');
  }

  private set(s: VoiceState): void {
    if (this.state === 'ended') return;
    this.state = s;
    this.cb.onState(s);
  }

  private send(ev: Record<string, unknown>): void {
    if (this.dc?.readyState === 'open') this.dc.send(JSON.stringify({ event_id: `mg_${++this.seq}`, ...ev }));
  }

  private onEvent(raw: string): void {
    let ev: { type: string; delta?: string; delegation?: { id: string } };
    try { ev = JSON.parse(raw); } catch { return; }
    switch (ev.type) {
      case 'session.input_transcript.delta':
        // A new turn starts after Carol has spoken: don't carry over words she already answered herself.
        if (this.answered) { this.userText = ''; this.answered = false; this.nudged = false; }
        this.lastInput = Date.now();
        this.userText += ev.delta ?? '';
        this.cb.onCaption('user', this.userText.trim());
        this.activity();
        this.unmuteOutput();
        if (this.reading?.utter) this.reading.stopped = true;   // interrupted: show the rest of the answer
        break;
      case 'session.output_transcript.delta': {
        // The transcript arrives ahead of Carol's voice; paceTick shows each word as she says it.
        if (!this.utter || this.utter.finished) {
          const r = this.reading;
          this.utter = { n: ++utterances, text: '', voiced: 0, quietMs: 0, shown: -1, finished: false, filler: this.pending > 0 && !r };
          if (r && !r.stopped) {
            if (!r.utter) r.utter = this.utter;
            else if (this.readingOn()) {
              // She paused between the two parts of the answer: carry on counting from where she was.
              r.voicedBase += r.utter.voiced; r.heardBase += r.utter.text.length + 1; r.utter = this.utter;
            }
          }
        }
        this.utter.text += ev.delta ?? '';
        this.lastDelta = Date.now();
        this.answered = true;
        this.activity();
        if ((this.pending === 0 || this.reading) && !this.outputMuted) this.set('speaking');
        break;
      }
      case 'session.delegation.created':
        this.answered = true;
        this.unmuteOutput();
        if (ev.delegation?.id) void this.handleDelegation(ev.delegation.id);
        break;
      default:
        if (ev.type === 'error' || ev.type.endsWith('.failed')) this.errors++;
        break;
    }
  }

  private async handleDelegation(id: string): Promise<void> {
    const said = this.userText.trim();
    this.userText = '';
    this.reading = null;
    this.pending++;
    this.set('thinking');
    const r: Reading = { ends: [], total: 0, textLen: 0, final: false, stopped: false, utter: null, voicedBase: 0, heardBase: 0, offset: 0 };
    const rest = this.lang === 'es' ? 'El resto está en la pantalla.' : 'The rest is on your screen.';
    let chars = 0;
    let capped = false;
    const early: string[] = [];   // steps sent before the answer was complete
    const units = (md: string, final: boolean) => speechUnits(md, this.lang, final).map((u) => u.replace(/\s+/g, ' ').trim()).filter(Boolean);
    // Ask GPT-Live to read these steps exactly; the first part starts her reading, a later part continues it.
    const append = (parts: string[], first: boolean) => {
      const say: string[] = [];
      for (const p of parts) {
        if (capped) break;
        if (chars + p.length > MAX_SAY_CHARS) { say.push(rest); capped = true; break; }
        say.push(p);
        chars += p.length + 1;
        r.ends.push((r.total += voicedLength(p)));
      }
      if (!say.length) return;
      const text = say.join(' ').replace(/[<>]/g, '');
      r.textLen += text.length + 1;
      if (!this.reading) { if (this.utter) this.utter.finished = true; this.reading = r; }   // what she says next is the answer
      this.send({ type: 'session.instructions.append', delegation_id: id, content: first
        ? `Read the following exactly, without an introduction or explanation: <say>${text}</say>`
        : `When you finish what you are reading, continue straight on and read the following exactly, with no introduction or comment: <say>${text}</say>` });
    };
    try {
      if (!said) throw new Error('nothing heard');
      let done = false;
      const finish = (all: string[]) => {
        done = true;
        if (early.length && all[0] !== early[0]) r.offset = early.length;   // the early step was replaced
        append(early.length && !r.offset ? all.slice(1) : all, !early.length);
      };
      const answer = await this.cb.delegate(said, (soFar, final) => {
        if (done) return;
        if (final) {
          // The spoken part is final; the server may still add detail (not spoken), so read on now.
          const all = units(soFar, true);
          if (all.length) finish(all);
          return;
        }
        // Start reading as soon as the first step is complete and a second has begun (a lone first paragraph may
        // still be a preamble that Sol replaces after looking something up).
        if (early.length || r.stopped) return;
        const u = units(soFar, false);
        if (u.length >= 2) { early.push(u[0]!); append([u[0]!], true); }
      });
      if (!done) {
        const all = units(answer, true);
        if (!all.length && !early.length) throw new Error('nothing to say');
        finish(all);
      }
    } catch {
      if (!early.length) {
        r.ends = []; r.total = 0;
        this.send({ type: 'session.instructions.append', delegation_id: id, content: `Read the following exactly, without an introduction or explanation: <say>${
          this.lang === 'es' ? 'Lo siento, no pude encontrar esa información. ¿Podría repetirlo, por favor?' : "I'm sorry, I couldn't get that information. Could you say that again, please?"}</say>` });
        if (this.utter) this.utter.finished = true;
      }
    } finally {
      r.final = true;
      this.pending--;
    }
  }
}
