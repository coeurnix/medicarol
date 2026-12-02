// Streaming playback of Carol's read-aloud audio (PCM16 mono 24 kHz) with a paragraph queue.
// Paragraphs are spoken as soon as they are complete, so audio starts before the whole answer has arrived.
//
// The queue also keeps a timeline of what is playing, so the app can highlight the paragraph and word being
// spoken: `playback()` maps the audio clock to a position in the spoken stream and the paragraph there.

import { missingNumbers, toSpeech, wordWeight } from '../shared/speech';
import { speechParagraphs, speechUnit } from '../shared/slides';
import type { Lang } from '../shared/types';
import { speech } from './api';

const RATE = 24000;
let ctx: AudioContext | null = null;

/**
 * iPhone/iPad (Safari 16.4+ Audio Session API). "playback" lets Carol be heard even when the phone is on silent,
 * but it is output-only: iOS refuses the microphone while it is set. So switch to "play-and-record" before using
 * the microphone (sound check, voice conversations) and back to "playback" afterwards.
 */
type AudioMode = 'playback' | 'record';
let audioMode: AudioMode = 'playback';
export function setAudioMode(mode: AudioMode): void {
  audioMode = mode;
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (session) { try { session.type = mode === 'record' ? 'play-and-record' : 'playback'; } catch { /* not supported */ } }
}
export function audioSessionType(): string {
  return (navigator as unknown as { audioSession?: { type: string } }).audioSession?.type ?? 'not available';
}

/** Call from a user gesture (tap/click) so mobile browsers allow audio. */
export function unlockAudio(): void {
  setAudioMode(audioMode);
  if (!ctx) ctx = new AudioContext({ sampleRate: RATE });
  if (ctx.state === 'suspended') void ctx.resume();
}

/** A short, gentle three-note chime, generated locally (no network), to test the speakers. */
export async function playTestSound(): Promise<void> {
  unlockAudio();
  const ac = ctx!;
  if (ac.state === 'suspended') await ac.resume().catch(() => {});
  const t0 = ac.currentTime + 0.05;
  [523.25, 659.25, 783.99].forEach((f, i) => {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = f;
    const t = t0 + i * 0.32;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.35, t + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    osc.connect(gain).connect(ac.destination);
    osc.start(t);
    osc.stop(t + 0.95);
  });
  await new Promise((r) => setTimeout(r, 1700));
}

/** For the sound check's diagnostic details. */
export function audioStatus(): string {
  return ctx ? `${ctx.state}, ${ctx.sampleRate} Hz, output latency ${Math.round(((ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0) * 1000)} ms` : 'not started';
}

type Listener = (state: { speaking: boolean; messageId: string | null; mismatch?: boolean; failed?: boolean }) => void;

interface Segment { start: number; end: number; pos: number }          // audio-clock times; stream sample position at start
interface ParaMark { para: number; pos0: number; pos1?: number; weight: number }

export interface Playback {
  messageId: string | null;
  /** Index of the paragraph being spoken (as in speechParagraphs), or null. */
  para: number | null;
  /** 0..1 through that paragraph. */
  progress: number;
}

export class SpeechQueue {
  private queue: { text: string; written: string; para: number }[] = [];
  private spokenParas = 0;
  private abort: AbortController | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private nextTime = 0;
  private running = false;
  private messageId: string | null = null;
  private lang: Lang = 'en';
  private mismatch = false;
  // Timeline
  private streamPos = 0;
  private segments: Segment[] = [];
  private marks: ParaMark[] = [];
  private secPerWeight = 0.2;
  private token = 0;                   // bumped on stop(), so stale runs exit
  private finalized = false;           // the whole answer has arrived
  private failed = false;
  constructor(private onState: Listener) {}

  /** Start (or restart) reading a message. */
  begin(messageId: string, lang: Lang): void {
    this.stop();
    this.messageId = messageId;
    this.lang = lang;
    this.spokenParas = 0;
    this.mismatch = false;
    this.finalized = false;
    this.failed = false;
    this.streamPos = 0;
    this.segments = [];
    this.marks = [];
  }

  /** Feed the answer as it streams. Completed paragraphs in the main part are queued for speech. */
  feed(markdown: string, final: boolean): void {
    if (!this.messageId) return;
    const paras = speechParagraphs(markdown);
    const detailsStarted = /<details>/i.test(markdown);
    const complete = final || detailsStarted ? paras.length : Math.max(0, paras.length - 1);
    for (let i = this.spokenParas; i < complete; i++) {
      const spoken = speechUnit(paras[i]!, this.lang);
      if (spoken.trim()) this.queue.push({ text: spoken, written: paras[i]!, para: i });
    }
    this.spokenParas = Math.max(this.spokenParas, complete);
    if (final) this.finalized = true;
    if (this.queue.length || final) void this.run();
  }

  /** Discard what was queued (Carol's preamble was replaced). */
  reset(): void {
    const id = this.messageId;
    const lang = this.lang;
    this.stop();
    if (id) this.begin(id, lang);
  }

  stop(): void {
    this.token++;
    this.queue = [];
    this.abort?.abort();
    this.abort = null;
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    this.sources = [];
    this.nextTime = 0;
    this.running = false;
    this.spokenParas = 0;
    this.segments = [];
    this.marks = [];
    const id = this.messageId;
    this.messageId = null;
    if (id) this.onState({ speaking: false, messageId: null });
  }

  get speakingId(): string | null {
    return this.messageId;
  }

  /** Where playback is right now (call once per animation frame). */
  playback(): Playback {
    const none: Playback = { messageId: this.messageId, para: null, progress: 0 };
    if (!ctx || !this.messageId || !this.segments.length) return none;
    const now = ctx.currentTime;
    let pos = -1;
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const s = this.segments[i]!;
      if (now >= s.start) {
        pos = s.pos + Math.min(now, s.end) * RATE - s.start * RATE;
        break;
      }
    }
    if (pos < 0) return none;
    const mark = [...this.marks].reverse().find((m) => pos >= m.pos0);
    if (!mark) return none;
    const length = mark.pos1 !== undefined ? mark.pos1 - mark.pos0 : mark.weight * this.secPerWeight * RATE;
    const progress = Math.min(mark.pos1 !== undefined ? 1 : 0.97, Math.max(0, (pos - mark.pos0) / Math.max(1, length)));
    if (mark.pos1 !== undefined && pos >= mark.pos1) return { ...none, para: mark.para, progress: 1 };
    return { messageId: this.messageId, para: mark.para, progress };
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const id = this.messageId;
    const token = this.token;
    this.onState({ speaking: true, messageId: id });
    try {
      while (this.queue.length && this.token === token) {
        const item = this.queue.shift()!;
        this.abort = new AbortController();
        const gen = speech(item.text, this.lang, this.abort.signal);
        const mark: ParaMark = { para: item.para, pos0: this.streamPos, weight: item.text.split(/\s+/).reduce((n, w) => n + wordWeight(w), 0) };
        this.marks.push(mark);
        let pending: Int16Array[] = [];
        let pendingLen = 0;
        for (;;) {
          const r = await gen.next();
          if (this.token !== token) return;
          if (r.done) {
            if (pendingLen) this.schedule(pending, pendingLen);
            if (r.value && missingNumbers(item.written, r.value).length) this.mismatch = true;
            break;
          }
          pending.push(r.value);
          pendingLen += r.value.length;
          if (pendingLen >= RATE * 0.25) { this.schedule(pending, pendingLen); pending = []; pendingLen = 0; }
        }
        mark.pos1 = this.streamPos;
        // Learn this voice's pace, so the highlight of the next paragraph keeps up before its length is known.
        if (mark.weight > 8) this.secPerWeight = 0.7 * this.secPerWeight + 0.3 * ((mark.pos1 - mark.pos0) / RATE / mark.weight);
      }
      // Wait for the scheduled audio to finish.
      while (ctx && this.token === token && ctx.currentTime < this.nextTime) await new Promise((r) => setTimeout(r, 150));
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        console.warn('speech failed', (e as Error).message);
        if (this.token === token) { this.queue = []; this.finalized = true; this.failed = true; }
      }
    } finally {
      if (this.token === token) {
        this.running = false;
        if (this.queue.length) void this.run();
        else if (this.finalized) {
          this.onState({ speaking: false, messageId: null, mismatch: this.mismatch, failed: this.failed });
          this.messageId = null;
        }
        // Otherwise more of the answer is still arriving: the next complete paragraph restarts the run.
      }
    }
  }

  private schedule(chunks: Int16Array[], length: number): void {
    if (!ctx) unlockAudio();
    const ac = ctx!;
    const pcm = new Int16Array(length);
    let o = 0;
    for (const c of chunks) { pcm.set(c, o); o += c.length; }
    const buffer = ac.createBuffer(1, length, RATE);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = pcm[i]! / 32768;
    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.connect(ac.destination);
    const start = Math.max(ac.currentTime + 0.05, this.nextTime);
    src.start(start);
    this.nextTime = start + buffer.duration;
    this.segments.push({ start, end: this.nextTime, pos: this.streamPos });
    this.streamPos += length;
    this.sources.push(src);
    src.onended = () => { this.sources = this.sources.filter((s) => s !== src); };
  }
}

/**
 * Ask for the microphone. Switches the iOS audio session to recording first, and retries with plain
 * `{ audio: true }` if the browser rejects the processing options. Throws the browser's error (its .name says why).
 */
export async function openMicrophone(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    const e = new Error('navigator.mediaDevices is not available');
    e.name = 'NoMediaDevices';
    throw e;
  }
  setAudioMode('record');
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'NotFoundError') { setAudioMode('playback'); throw e; }
    try { return await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e2) { setAudioMode('playback'); throw e2; }
  }
}
