// Voice conversations with Gemini Live, relayed by the Worker (see worker/gemini/relay.ts).
// The microphone is sent as 16 kHz PCM over a WebSocket to our own server; Carol's voice comes back as 24 kHz PCM
// and is played with Web Audio. Her words appear as she says them, paced by how much of her audio has played.
// Unlike the GPT-Live path there is no separate written answer: each finished exchange arrives as a transcript
// with its sources and a signature (so it can be emailed), and the completeness check may add written detail.

import type { Audience, ChatTurn, Lang, Profile, ProfileUpdate, SourceRef } from '../shared/types';
import { ApiError, reportVoiceUsage, startLiveSession } from './api';
import { openMicrophone, playTestSound, setAudioMode } from './audio';
import type { AutoEndReason, ReadingProgress, VoiceError, VoiceState } from './voice';

export interface LiveTurn { text: string; q: string; sources: SourceRef[]; sig?: string; interrupted: boolean }

export interface LiveCallbacks {
  onState: (s: VoiceState) => void;
  /** Live captions: what the person is saying; what Carol has said so far in exchange `n`. */
  onCaption: (who: 'user' | 'carol', text: string, info?: { utterance: number; reading: boolean; filler: boolean }) => void;
  /** What the person said that Carol is answering (exchange `n`); may be updated once as recognition catches up. */
  onUserTurn: (n: number, text: string) => void;
  /** Carol finished exchange `n`. */
  onTurn: (n: number, turn: LiveTurn) => void;
  /** The completeness check added written detail to exchange `n`. */
  onRevise: (n: number, turn: { text: string; sources: SourceRef[]; sig: string }) => void;
  onProfile: (n: number, updates: ProfileUpdate[]) => void;
  onStatus?: (text: string) => void;
  onError: (kind: VoiceError) => void;
  onQuiet?: (warn: boolean) => void;
  onAutoEnd?: (reason: AutoEndReason) => void;
  /** The conversation so far, so talking continues where typing left off. */
  context: () => { profile: Profile; history: ChatTurn[]; summary?: string; today: string };
}

const QUIET_WARN_S = 40;
const QUIET_END_S = 65;
const MAX_SESSION_S = 20 * 60;

interface Spoken { n: number; text: string; recv: number; chunks: { start: number; dur: number }[]; shown: number; interrupted: boolean }

export class GeminiVoiceSession {
  private ws: WebSocket | null = null;
  private mic: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private capture: AudioWorkletNode | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private nextTime = 0;
  private state: VoiceState = 'starting';
  private started = 0;
  private lastActivity = 0;
  private warned = false;
  private muted = false;
  private outputMuted = false;
  private userText = '';
  private spoken: Spoken | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pace: ReturnType<typeof setInterval> | null = null;
  private endReason = 'user';
  private errors = 0;
  /** Finished exchanges waiting for Carol's audio to finish playing (so the text never runs ahead of her voice). */
  private held: { n: number; turn: LiveTurn; revise?: { text: string; sources: SourceRef[]; sig: string } }[] = [];
  private readonly onVisibility = () => { if (document.hidden && this.state !== 'ended') this.autoEnd('hidden'); };

  constructor(private lang: Lang, private cb: LiveCallbacks, private audience: Audience = 'self') {}

  async start(): Promise<void> {
    this.set('starting');
    try { this.ctx = new AudioContext(); void this.ctx.resume(); } catch { this.ctx = null; }
    const resume = () => { if (this.ctx?.state === 'suspended' && this.state !== 'ended') void this.ctx.resume().catch(() => {}); };
    this.ctx?.addEventListener('statechange', resume);
    navigator.mediaDevices?.addEventListener?.('devicechange', resume);
    try {
      this.mic = await openMicrophone();
    } catch {
      this.cb.onError('mic');
      this.end(false);
      return;
    }
    try {
      if (!this.ctx) throw new Error('no audio');
      await this.ctx.audioWorklet.addModule('/pcm-capture.js');
      const { ticket } = await startLiveSession(this.lang, this.audience);
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/voice/live?ticket=${encodeURIComponent(ticket)}`);
      this.ws = ws;
      ws.onopen = () => {
        const c = this.cb.context();
        ws.send(JSON.stringify({ t: 'start', profile: c.profile, history: c.history, summary: c.summary, today: c.today }));
      };
      ws.onmessage = (m) => this.onMessage(typeof m.data === 'string' ? m.data : '');
      ws.onclose = () => {
        if (this.state === 'ended') return;
        const quiet = (Date.now() - this.lastActivity) / 1000;
        this.end(true);
        if (this.started && quiet >= 20) this.cb.onAutoEnd?.('quiet');
        else if (!this.started) this.cb.onError('unavailable');
      };
      // Microphone -> 16 kHz PCM chunks -> server.
      const src = this.ctx.createMediaStreamSource(this.mic);
      const node = new AudioWorkletNode(this.ctx, 'pcm-capture');
      node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
        if (this.muted || this.ws?.readyState !== WebSocket.OPEN || !this.started) return;
        const bytes = new Uint8Array(e.data);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
        this.ws.send(`{"t":"a","d":"${btoa(bin)}"}`);
      };
      const sink = this.ctx.createGain();
      sink.gain.value = 0;
      src.connect(node).connect(sink).connect(this.ctx.destination);
      this.capture = node;
    } catch (e) {
      const code = e instanceof ApiError ? e.code : '';
      this.cb.onError(code.startsWith('budget') ? 'budget' : code === 'voice_busy' ? 'busy' : 'unavailable');
      this.end(false);
    }
  }

  private onMessage(raw: string): void {
    let m: Record<string, any>;   // eslint-disable-line @typescript-eslint/no-explicit-any
    try { m = JSON.parse(raw); } catch { return; }
    switch (m.t) {
      case 'ready':
        this.started = Date.now();
        this.lastActivity = this.started;
        this.timer = setInterval(() => this.watch(), 1000);
        this.pace = setInterval(() => this.paceTick(), 60);
        document.addEventListener('visibilitychange', this.onVisibility);
        window.addEventListener('pagehide', this.onVisibility);
        this.set('listening');
        break;
      case 'au': this.play(String(m.d ?? '')); break;
      case 'in':
        this.userText += String(m.text ?? '');
        this.cb.onCaption('user', this.userText.trim());
        this.activity();
        this.outputMuted = false;
        if (this.state !== 'speaking') this.set('listening');
        break;
      case 'user':
        this.userText = '';
        this.cb.onCaption('user', '');
        this.cb.onUserTurn(Number(m.n), String(m.text ?? ''));
        break;
      case 'out': {
        const n = Number(m.n);
        if (!this.spoken || this.spoken.n !== n) this.spoken = { n, text: '', recv: 0, chunks: [], shown: -1, interrupted: false };
        this.spoken.text += String(m.text ?? '');
        this.activity();
        break;
      }
      case 'status':
        this.cb.onStatus?.(String(m.text ?? ''));
        this.set('thinking');
        this.activity();
        break;
      case 'interrupted':
        this.flush();
        if (this.spoken) this.spoken.interrupted = true;
        break;
      case 'profile': this.cb.onProfile(Number(m.n), (m.updates ?? []) as ProfileUpdate[]); break;
      case 'turn': {
        const n = Number(m.n);
        const s = this.spoken?.n === n ? this.spoken : null;
        let text = String(m.text ?? '');
        let sig = m.sig as string | undefined;
        // Interrupted: show only what she got to say (the unsaid rest isn't part of the conversation).
        if (m.interrupted && s) {
          const words = text.split(/\s+/).filter(Boolean);
          const heard = Math.max(0, this.wordsPlayed(s, words.length));
          if (heard < words.length) { text = `${words.slice(0, heard).join(' ')}…`; sig = undefined; }
        }
        this.held.push({ n, turn: { text, q: String(m.q ?? ''), sources: (m.sources ?? []) as SourceRef[], sig, interrupted: !!m.interrupted } });
        this.release();
        break;
      }
      case 'revise': {
        const r = { text: String(m.text ?? ''), sources: (m.sources ?? []) as SourceRef[], sig: String(m.sig ?? '') };
        const h = this.held.find((x) => x.n === Number(m.n));
        if (h) h.revise = r; else this.cb.onRevise(Number(m.n), r);
        break;
      }
      case 'error': this.errors++; break;
      case 'ended':
        this.endReason = String(m.reason ?? 'server');
        if (m.reason === 'quiet' || m.reason === 'limit') this.autoEnd(m.reason as AutoEndReason);
        else if (m.reason === 'budget') { this.cb.onError('budget'); this.end(true); }
        break;
    }
  }

  /** Queue Carol's audio (24 kHz PCM) right after what is already playing. */
  private play(b64: string): void {
    if (!this.ctx || !b64) return;
    this.activity();
    const bin = atob(b64);
    const pcm = new Int16Array(bin.length >> 1);
    for (let i = 0; i < pcm.length; i++) {
      const v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      pcm[i] = v >= 0x8000 ? v - 0x10000 : v;
    }
    const dur = pcm.length / 24000;
    if (this.spoken) this.spoken.recv += dur;
    if (this.outputMuted) return;
    const buf = this.ctx.createBuffer(1, pcm.length, 24000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i]! / 0x8000;
    const node = this.ctx.createBufferSource();
    node.buffer = buf;
    node.connect(this.ctx.destination);
    const at = Math.max(this.ctx.currentTime + 0.06, this.nextTime);
    node.start(at);
    this.nextTime = at + dur;
    this.sources.push(node);
    node.onended = () => { this.sources = this.sources.filter((x) => x !== node); };
    this.spoken?.chunks.push({ start: at, dur });
    if (this.state !== 'speaking') this.set('speaking');
  }

  private flush(): void {
    for (const s of this.sources) { try { s.stop(); } catch { /* already stopped */ } }
    this.sources = [];
    this.nextTime = 0;
  }

  /** How many words of exchange `s` have been heard, from how much of its audio has played. */
  private wordsPlayed(s: Spoken, total: number): number {
    const now = this.ctx?.currentTime ?? 0;
    const played = s.chunks.reduce((t, c) => t + Math.min(c.dur, Math.max(0, now - c.start)), 0);
    if (!s.recv) return 0;
    return Math.min(total, Math.floor((total * played) / s.recv + 0.3));
  }

  /** Hand over finished exchanges once their audio has played (or was cut off). */
  private release(): void {
    while (this.held.length) {
      const h = this.held[0]!;
      const playing = this.spoken?.n === h.n && !h.turn.interrupted && !this.outputMuted && !!this.ctx && this.ctx.currentTime < this.nextTime;
      if (playing) return;
      this.held.shift();
      this.cb.onTurn(h.n, h.turn);
      if (h.revise) this.cb.onRevise(h.n, h.revise);
    }
  }

  private paceTick(): void {
    this.release();
    const s = this.spoken;
    if (!s) return;
    const words = s.text.trim().split(/\s+/).filter(Boolean);
    const n = this.outputMuted ? words.length : this.wordsPlayed(s, words.length);
    if (n !== s.shown) {
      s.shown = n;
      this.cb.onCaption('carol', words.slice(0, n).join(' '), { utterance: s.n, reading: false, filler: false });
    }
    if (this.state === 'speaking' && (!this.ctx || this.ctx.currentTime > this.nextTime + 0.3)) this.set('listening');
  }

  progress(): ReadingProgress | null { return null; }

  stopSpeaking(): void {
    this.outputMuted = true;
    this.flush();
    this.set('listening');
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted && this.ws?.readyState === WebSocket.OPEN) this.ws.send('{"t":"mute"}');
  }

  private watch(): void {
    const quiet = (Date.now() - this.lastActivity) / 1000;
    if (quiet >= QUIET_END_S) return this.autoEnd('quiet');
    if (quiet >= QUIET_WARN_S && !this.warned) {
      this.warned = true;
      this.cb.onQuiet?.(true);
      void playTestSound().catch(() => {});
    }
    if ((Date.now() - this.started) / 1000 >= MAX_SESSION_S) this.autoEnd('limit');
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

  end(report = true): void {
    if (this.state === 'ended') return;
    if (report && this.started) reportVoiceUsage({ seconds: Math.round((Date.now() - this.started) / 1000), errors: this.errors, reason: this.endReason });
    if (this.timer) clearInterval(this.timer);
    if (this.pace) clearInterval(this.pace);
    this.timer = null; this.pace = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('pagehide', this.onVisibility);
    try { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('{"t":"end"}'); } catch { /* closed */ }
    try { this.ws?.close(); } catch { /* closed */ }
    this.ws = null;
    this.flush();
    this.capture?.disconnect();
    this.capture = null;
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.mic = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    setAudioMode('playback');
    for (const h of this.held.splice(0)) { this.cb.onTurn(h.n, h.turn); if (h.revise) this.cb.onRevise(h.n, h.revise); }
    this.set('ended');
  }

  private set(s: VoiceState): void {
    if (this.state === 'ended') return;
    this.state = s;
    this.cb.onState(s);
  }
}
