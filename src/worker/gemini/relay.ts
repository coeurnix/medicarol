// Voice conversations with Gemini Live (VOICE_BACKEND=gemini).
//
// Gemini Live listens and speaks itself, using Carol's instructions and tools; no second model writes the answer.
// The browser never talks to Google: it opens a WebSocket to this Worker (/api/voice/live), which keeps the API key,
// runs Carol's tools against MediCarol's data, and relays audio both ways:
//
//   browser ⇄ (our small JSON protocol) ⇄ GeminiRelay ⇄ (Gemini Live BidiGenerateContent) ⇄ Google
//
// Cost control. Gemini Live has no prompt caching: every generation (each reply, and each round after a tool call)
// is billed for the whole context again. So the relay keeps the context small. When a generation's prompt passes
// GEMINI_COMPACT_TOKENS, a cheap model (GEMINI_COMPACT_MODEL, default COMPACT_MODEL) folds the older exchanges into
// a summary, and at the next quiet moment the relay swaps in a fresh Gemini session that starts from the
// instructions, the summary and the last few exchanges word for word (tool results from earlier exchanges are
// dropped; Carol looks things up again if needed). The same swap handles Google's ~10-minute connection limit
// (goAway). Gemini's own sliding-window compression stays on as a backstop.
//
// Privacy: nothing said is logged; logs hold counts, timings and token totals only. The transcript lives in memory
// for the length of the call (for compaction, the completeness check and signing answers for email).

import type { Env } from '../env';
import { addUsage, optionalLimit, today } from '../guard';
import { errorFacts } from '../log';
import { createResponse, tally, type UsageStats } from '../openai';
import { signAnswer } from '../speechsig';
import { ToolContext } from '../tools/context';
import { runTool, statusFor } from '../tools/index';
import { checkAnswer, type CheckStats } from '../agent/check';
import { compactRequest, MAX_SUMMARY_CHARS, summaryMessage } from '../agent/compact';
import { conversationContext, DIRECT_VOICE_PROMPT, profileMessage } from '../agent/prompt';
import { COUNSELOR_GREETING, GREETING } from '../voice';
import { MAX_VOICE_S } from '../monitor';
import { applyUpdates } from '../../web/profile';
import { CITATION } from '../../shared/speech';
import { emptyProfile, type ChatRequest, type ChatTurn, type Profile, type ProfileUpdate, type SourceRef } from '../../shared/types';
import { geminiFunctionDeclarations, withoutCodes } from './tools';
import type { LiveTicket } from './ticket';

const GEMINI_WS = 'https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const KEEP_RECENT = 4;              // messages kept word for word when the context is compacted (two exchanges)
const DEFAULT_COMPACT_TOKENS = 24_000;
const TICK_MS = 1000;
const CHARGE_EVERY_S = 30;
const QUIET_END_S = 90;             // backstop: the browser ends quiet conversations after 65 s
const MAX_AUDIO_CHUNK = 64_000;     // base64 characters per audio message from the browser (~2 s)
const MAX_BUFFERED = 150;           // audio messages held while a fresh session starts (~6 s)

/** Gemini list prices (USD per 1M tokens, paid tier, 2026-12-02) expressed in MediCarol budget units, where one
 *  unit is one uncached Sol input token ($2.00/M), the same unit /api/chat charges. */
const UNITS = { textIn: 0.75 / 2, audioIn: 3 / 2, mediaIn: 1 / 2, textOut: 4.5 / 2, audioOut: 12 / 2 };

interface Exchange {
  n: number;
  q: string;
  text: string;
  ctx: ToolContext;
  startedAt: number;
  inputEndAt: number;
  firstAudioAt: number;
  audioBytes: number;
  outputStarted: boolean;
  interrupted: boolean;
  tools: string[];
  web: SourceRef[];
  queries: Set<string>;
}

interface GeminiUsage { generations: number; textIn: number; audioIn: number; mediaIn: number; textOut: number; audioOut: number; thoughts: number; cached: number; maxPrompt: number }

type Inbound =
  | { t: 'start'; profile?: Profile; history?: ChatTurn[]; summary?: string; today?: string; greet?: boolean; audio?: boolean; thinking?: string }
  | { t: 'a'; d: string }
  | { t: 'text'; text: string }
  | { t: 'mute' }
  | { t: 'end' };

export class GeminiRelay {
  private up: WebSocket | null = null;
  private upReady = false;
  private swapping = false;
  private buffered: string[] = [];
  private started = Date.now();
  private charged = 0;
  private lastActivity = Date.now();
  private lastInputAt = 0;
  private ended = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  private profile: Profile = emptyProfile();
  private today = today();
  private history: ChatTurn[] = [];   // typed conversation before the call, then each spoken exchange
  private covered = 0;                // history messages folded into `summary`
  private summary: string | undefined;
  private compacting = false;
  private rebuildReason: '' | 'compact' | 'goaway' | 'dropped' = '';
  private retryAt = 0;
  private sendAudio = true;
  private thinking = '';
  private search = false;

  private inText = '';
  private ex: Exchange | null = null;
  private exchanges = 0;
  private genHadToolCall = false;
  private toolsPending = 0;
  private lastPrompt = 0;
  private settling: Promise<void> = Promise.resolve();

  private gemini: GeminiUsage = { generations: 0, textIn: 0, audioIn: 0, mediaIn: 0, textOut: 0, audioOut: 0, thoughts: 0, cached: 0, maxPrompt: 0 };
  private openai: UsageStats = { input: 0, output: 0, cached: 0, models: {} };
  private rebuilds = 0;
  private searches = 0;

  constructor(private env: Env, private ctx: ExecutionContext, private browser: WebSocket, private t: LiveTicket) {}

  start(): void {
    this.browser.accept();
    this.browser.addEventListener('message', (e) => { void this.onBrowser(typeof e.data === 'string' ? e.data : ''); });
    this.browser.addEventListener('close', () => this.end('client'));
    this.browser.addEventListener('error', () => this.end('client_error'));
  }

  // ---------------------------------------------------------------- browser side

  private toBrowser(msg: Record<string, unknown> | string): void {
    if (this.ended) return;
    try { this.browser.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch { /* closed */ }
  }

  private async onBrowser(raw: string): Promise<void> {
    if (raw.length > MAX_AUDIO_CHUNK + 200_000) return;
    let m: Inbound;
    try { m = JSON.parse(raw) as Inbound; } catch { return; }
    switch (m.t) {
      case 'start': {
        if (this.up || this.swapping) return;
        if (m.profile && typeof m.profile === 'object' && JSON.stringify(m.profile).length < 30_000) this.profile = { ...emptyProfile(), ...m.profile };
        if (Array.isArray(m.history)) {
          this.history = m.history.filter((x) => (x?.role === 'user' || x?.role === 'assistant') && typeof x.text === 'string').slice(-12)
            .map((x) => ({ role: x.role, text: x.text.slice(0, 4000) }));
        }
        if (typeof m.summary === 'string' && m.summary.trim()) this.summary = m.summary.slice(0, MAX_SUMMARY_CHARS);
        if (typeof m.today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.today)) this.today = m.today;
        this.sendAudio = m.audio !== false;
        // Evaluations may try another thinking level for their own sessions (service token only).
        if (this.t.trace && typeof m.thinking === 'string' && /^(|MINIMAL|LOW|MEDIUM|HIGH)$/i.test(m.thinking)) this.thinking = m.thinking.toUpperCase();
        this.search = await this.searchAllowed();
        this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
        const ok = await this.connect(false);
        if (!ok) return this.fail('upstream');
        this.toBrowser({ t: 'ready', search: this.search });
        if (m.greet !== false) {
          const g = (this.t.audience === 'counselor' ? COUNSELOR_GREETING : GREETING)[this.t.lang];
          this.upSend({ clientContent: { turns: [{ role: 'user', parts: [{ text: `(The person just opened a voice conversation.) ${g}` }] }], turnComplete: true } });
        }
        return;
      }
      case 'a': {
        if (typeof m.d !== 'string' || m.d.length > MAX_AUDIO_CHUNK || !/^[A-Za-z0-9+/]*={0,2}$/.test(m.d)) return;
        const msg = `{"realtimeInput":{"audio":{"data":"${m.d}","mimeType":"audio/pcm;rate=16000"}}}`;
        if (this.swapping || !this.upReady) { if (this.buffered.length < MAX_BUFFERED) this.buffered.push(msg); return; }
        this.upSendRaw(msg);
        return;
      }
      case 'text': {
        const text = typeof m.text === 'string' ? m.text.trim().slice(0, 4000) : '';
        if (!text || !this.upReady) return;
        this.inText = text;
        this.lastInputAt = Date.now();
        this.activity();
        this.upSend({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } });
        return;
      }
      case 'mute':
        this.upSend({ realtimeInput: { audioStreamEnd: true } });
        return;
      case 'end':
        this.end('user');
        return;
    }
  }

  // ---------------------------------------------------------------- Gemini side

  private instructions(resumed: boolean): string {
    const parts = [
      DIRECT_VOICE_PROMPT,
      conversationContext({ today: this.today, language: this.t.lang, mode: 'voice', preview: this.env.KEY_PROFILE !== 'private', audience: this.t.audience }),
    ];
    if (this.search) parts.push('- Web search (Google Search) is available, under the "Web search" rules above.');
    if (this.summary) parts.push(summaryMessage(this.summary));
    const recent = this.history.slice(this.covered);
    if (recent.length) {
      parts.push(`# Recent conversation, word for word\n\n${recent.map((x) => `${x.role === 'user' ? 'Person' : 'Carol'}: ${x.text}`).join('\n\n')}`);
    }
    parts.push(profileMessage(this.profile, this.t.audience));
    if (resumed) parts.push('The voice conversation is continuing after a brief technical pause the person did not notice. Do not greet them again. Wait for them to speak, then carry on naturally from the recent conversation.');
    return parts.join('\n\n');
  }

  private setup(resumed: boolean): Record<string, unknown> {
    const voice = (this.t.lang === 'es' ? this.env.GEMINI_VOICE_ES : this.env.GEMINI_VOICE_EN) || 'sulafat';
    const thinking = this.thinkingLevel();
    const tools: Record<string, unknown>[] = [{ functionDeclarations: geminiFunctionDeclarations(this.fastMode()) }];
    if (this.search) tools.push({ googleSearch: {} });
    return {
      setup: {
        model: `models/${this.env.GEMINI_LIVE_MODEL || 'gemini-4-live'}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          ...(thinking ? { thinkingConfig: { thinkingLevel: thinking } } : {}),
        },
        systemInstruction: { parts: [{ text: this.instructions(resumed) }] },
        tools,
        // Older adults often pause mid-sentence: wait a little longer before treating silence as the end of a turn.
        realtimeInputConfig: { automaticActivityDetection: { endOfSpeechSensitivity: 'END_SENSITIVITY_LOW', silenceDurationMs: 900 } },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // Backstop only: the relay compacts well before this (see top of file).
        contextWindowCompression: { triggerTokens: '90000', slidingWindow: { targetTokens: '40000' } },
      },
    };
  }

  /** Open a Gemini session and wait for setupComplete. `resumed`: a replacement for the current one. */
  private async connect(resumed: boolean): Promise<boolean> {
    if (!this.env.GEMINI_API_KEY) return false;
    let ws: WebSocket | null = null;
    try {
      const res = await fetch(GEMINI_WS, { headers: { Upgrade: 'websocket', 'x-goog-api-key': this.env.GEMINI_API_KEY } });
      ws = res.webSocket;
      if (!ws) throw new Error(`status ${res.status}`);
      ws.accept();
    } catch (e) {
      console.log(JSON.stringify({ evt: 'live_connect_error', ...errorFacts(e) }));
      return false;
    }
    const socket = ws;
    const ready = new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), 10_000);
      // Google sends binary frames (a Blob here); decode in order so events are handled as they were sent.
      let order = Promise.resolve();
      socket.addEventListener('message', (e) => {
        const data = e.data as string | ArrayBuffer | Blob;
        order = order.then(async () => {
          const raw = typeof data === 'string' ? data : data instanceof ArrayBuffer ? new TextDecoder().decode(data) : await data.text();
          if (raw.includes('"setupComplete"')) { clearTimeout(timeout); resolve(true); return; }
          if (this.up === socket) this.onGemini(raw);
          else if (raw.includes('"error"')) console.log(JSON.stringify({ evt: 'live_setup_error', head: raw.slice(0, 300) }));
        }).catch((err) => console.log(JSON.stringify({ evt: 'live_message_error', ...errorFacts(err) })));
      });
      socket.addEventListener('error', (e) => console.log(JSON.stringify({ evt: 'live_socket_error', message: String((e as ErrorEvent).message ?? '').slice(0, 200) })));
      socket.addEventListener('close', (e) => {
        clearTimeout(timeout);
        if (this.up !== socket) console.log(JSON.stringify({ evt: 'live_setup_closed', code: e.code, reason: String(e.reason ?? '').slice(0, 300) }));
        resolve(false);
        if (this.up === socket) this.onUpClosed(e.code, e.reason);
      });
    });
    socket.send(JSON.stringify(this.setup(resumed)));
    if (!(await ready)) {
      try { socket.close(); } catch { /* closed */ }
      return false;
    }
    const old = this.up;
    this.up = socket;
    this.upReady = true;
    if (old) { try { old.close(1000, 'replaced'); } catch { /* closed */ } }
    for (const m of this.buffered.splice(0)) this.upSendRaw(m);
    return true;
  }

  private upSend(msg: Record<string, unknown>): void { this.upSendRaw(JSON.stringify(msg)); }
  private upSendRaw(msg: string): void {
    try { this.up?.send(msg); } catch { /* closing */ }
  }

  private onUpClosed(code: number, reason: string): void {
    this.up = null;
    this.upReady = false;
    if (this.ended) return;
    console.log(JSON.stringify({ evt: 'live_upstream_closed', code, reason: reason.slice(0, 80) }));
    // Dropped (Google ended the connection): start a fresh session from the transcript straight away.
    this.rebuildReason = 'dropped';
    void this.rebuild();
  }

  private onGemini(raw: string): void {
    let ev: Record<string, any>;   // eslint-disable-line @typescript-eslint/no-explicit-any
    try { ev = JSON.parse(raw); } catch { return; }
    if (ev.usageMetadata) this.onUsage(ev.usageMetadata);
    if (ev.toolCall) void this.onToolCall(ev.toolCall.functionCalls ?? []);
    if (ev.goAway && !this.rebuildReason) this.rebuildReason = 'goaway';
    const sc = ev.serverContent;
    if (!sc) return;
    if (sc.inputTranscription?.text) this.onInput(String(sc.inputTranscription.text));
    for (const p of sc.modelTurn?.parts ?? []) {
      const d = p.inlineData?.data;
      if (typeof d === 'string' && String(p.inlineData.mimeType ?? '').startsWith('audio/')) {
        const ex = this.begin();
        if (!ex.firstAudioAt) ex.firstAudioAt = Date.now();
        ex.audioBytes += Math.floor((d.length * 3) / 4);
        ex.outputStarted = true;
        this.genHadToolCall = false;   // speaking after a lookup: this generation is the answer (blocking tools)
        if (this.sendAudio) this.toBrowser(`{"t":"au","d":"${d}"}`);
        this.activity();
      }
    }
    if (sc.outputTranscription?.text) {
      const ex = this.begin();
      ex.outputStarted = true;
      this.genHadToolCall = false;
      ex.text += sc.outputTranscription.text;
      this.toBrowser({ t: 'out', n: ex.n, text: sc.outputTranscription.text });
    }
    if (sc.groundingMetadata) this.onGrounding(sc.groundingMetadata);
    if (sc.interrupted) {
      if (this.ex) this.ex.interrupted = true;
      this.toBrowser({ t: 'interrupted' });
    }
    if (sc.turnComplete) {
      const toolRound = this.genHadToolCall;
      this.genHadToolCall = false;
      if (!toolRound && this.toolsPending === 0) this.finish();
    }
  }

  /** What the person said (speech recognition, streamed). */
  private onInput(delta: string): void {
    this.lastInputAt = Date.now();
    this.activity();
    const ex = this.ex;
    // Recognition can trail slightly behind Carol's first words: it still belongs to the question she is answering.
    if (ex && !ex.interrupted && Date.now() - ex.startedAt < 2000) {
      ex.q += delta;
      this.toBrowser({ t: 'user', n: ex.n, text: ex.q.trim() });
      return;
    }
    this.inText += delta;
    this.toBrowser({ t: 'in', text: delta });
  }

  /** The exchange Carol is responding to (started by her first words, audio or tool call). */
  private begin(): Exchange {
    if (this.ex) return this.ex;
    const q = this.inText.trim();
    this.inText = '';
    this.ex = {
      n: ++this.exchanges, q, text: '', ctx: new ToolContext(this.env, this.t.lang, this.profile, this.today), startedAt: Date.now(),
      inputEndAt: this.lastInputAt || Date.now(), firstAudioAt: 0, audioBytes: 0, outputStarted: false, interrupted: false, tools: [], web: [], queries: new Set(),
    };
    if (q) this.toBrowser({ t: 'user', n: this.ex.n, text: q });
    return this.ex;
  }

  private async onToolCall(calls: { id: string; name: string; args?: Record<string, unknown> }[]): Promise<void> {
    if (!calls.length) return;
    const ex = this.begin();
    this.genHadToolCall = true;
    this.toolsPending++;
    this.activity();
    const status = statusFor(calls[0]!.name, this.t.lang);
    if (status) this.toBrowser({ t: 'status', text: status });
    try {
      const responses = await Promise.all(calls.map(async (c) => {
        ex.tools.push(c.name);
        let result: unknown;
        try {
          result = withoutCodes(await runTool(ex.ctx, c.name, c.args ?? {}));
        } catch (e) {
          console.log(JSON.stringify({ evt: 'tool_error', tool: c.name, ...errorFacts(e) }));
          result = { error: 'The tool failed. Try a different approach or tell the person this information is unavailable right now.' };
        }
        if (this.t.trace) {
          const out = JSON.stringify(result);
          const limit = ['find_plans', 'get_plan_details', 'find_drug', 'check_drug_coverage', 'estimate_drug_costs'].includes(c.name) ? 12000 : 4000;
          this.toBrowser({ t: 'trace', tool: c.name, args: JSON.stringify(c.args ?? {}).slice(0, 1000), result: out.length > limit ? `${out.slice(0, limit)}… [truncated]` : out });
        }
        // Blocking in fast mode (no scheduling needed); with thinking, wait until Carol finishes any "let me check".
        return { id: c.id, name: c.name, response: { result, ...(this.fastMode() ? {} : { scheduling: 'WHEN_IDLE' }) } };
      }));
      if (ex.ctx.profileUpdates.length) {
        const updates = ex.ctx.profileUpdates.splice(0);
        this.profile = applyUpdates(this.profile, updates);
        this.toBrowser({ t: 'profile', n: ex.n, updates });
      }
      this.upSend({ toolResponse: { functionResponses: responses } });
    } finally {
      this.toolsPending--;
    }
  }

  private onGrounding(g: { webSearchQueries?: string[]; groundingChunks?: { web?: { uri?: string; title?: string } }[] }): void {
    const ex = this.begin();
    for (const q of g.webSearchQueries ?? []) {
      if (ex.queries.has(q)) continue;
      ex.queries.add(q);
      this.searches++;
      void addUsage(this.env, this.t.client, 'searches', 1).catch(() => {});
    }
    for (const c of g.groundingChunks ?? []) {
      const uri = c.web?.uri;
      if (!uri || ex.web.some((w) => w.url === uri)) continue;
      ex.web.push({ id: '', title: c.web?.title || uri, publisher: this.t.lang === 'es' ? 'Resultado de búsqueda web (Google)' : 'Web search result (Google)', url: uri, date: this.today });
    }
  }

  private onUsage(u: Record<string, any>): void {   // eslint-disable-line @typescript-eslint/no-explicit-any
    const g = this.gemini;
    g.generations++;
    const prompt = Number(u.promptTokenCount ?? 0);
    this.lastPrompt = prompt;
    g.maxPrompt = Math.max(g.maxPrompt, prompt);
    let counted = 0;
    for (const d of u.promptTokensDetails ?? []) {
      const n = Number(d.tokenCount ?? 0);
      counted += n;
      if (d.modality === 'AUDIO') g.audioIn += n; else if (d.modality === 'TEXT') g.textIn += n; else g.mediaIn += n;
    }
    g.textIn += Math.max(0, prompt - counted);   // tool use prompts and anything not broken down
    g.textIn += Number(u.toolUsePromptTokenCount ?? 0);
    let out = 0;
    for (const d of u.responseTokensDetails ?? []) {
      const n = Number(d.tokenCount ?? 0);
      out += n;
      if (d.modality === 'AUDIO') g.audioOut += n; else g.textOut += n;
    }
    g.textOut += Math.max(0, Number(u.responseTokenCount ?? 0) - out);
    g.thoughts += Number(u.thoughtsTokenCount ?? 0);
    g.cached += Number(u.cachedContentTokenCount ?? 0);
    const units = UNITS.textIn * (prompt - sumModality(u.promptTokensDetails, 'AUDIO') - sumOther(u.promptTokensDetails))
      + UNITS.audioIn * sumModality(u.promptTokensDetails, 'AUDIO') + UNITS.mediaIn * sumOther(u.promptTokensDetails)
      + UNITS.textOut * (Number(u.responseTokenCount ?? 0) - sumModality(u.responseTokensDetails, 'AUDIO') + Number(u.thoughtsTokenCount ?? 0))
      + UNITS.audioOut * sumModality(u.responseTokensDetails, 'AUDIO');
    void addUsage(this.env, this.t.client, 'tokens', Math.round(units)).catch(() => {});
    const limit = Number(this.env.GEMINI_COMPACT_TOKENS) || DEFAULT_COMPACT_TOKENS;
    if (prompt > limit) void this.compact();
  }

  /** Carol finished speaking: record the exchange, give the browser the answer with its sources, signed for email. */
  private finish(): void {
    const ex = this.ex;
    if (!ex) return;
    this.ex = null;
    this.settling = this.settling.then(() => this.settle(ex)).catch((e) => console.log(JSON.stringify({ evt: 'live_settle_error', ...errorFacts(e) })));
  }

  private async settle(ex: Exchange): Promise<void> {
    const text = ex.text.replace(CITATION, '').replace(/([.!?])(?=[A-ZÁÉÍÓÚ¿¡])/g, '$1 ').replace(/\s+/g, ' ').trim();
    const sources = withSources(await ex.ctx.allSources(), ex.web);
    const sig = ex.q && text ? await signAnswer(this.env, ex.q, text, sources) : undefined;
    const latency = ex.firstAudioAt ? ex.firstAudioAt - ex.inputEndAt : null;
    this.toBrowser({ t: 'turn', n: ex.n, q: ex.q, text, sources, sig, interrupted: ex.interrupted, tools: ex.tools,
      audio_s: Math.round((ex.audioBytes / 48_000) * 10) / 10, latency_ms: latency, searches: [...ex.queries] });
    if (ex.q) this.history.push({ role: 'user', text: ex.q });
    if (text) this.history.push({ role: 'assistant', text });
    console.log(JSON.stringify({ evt: 'live_turn', n: ex.n, tools: ex.tools, ms: Date.now() - ex.startedAt, latency_ms: latency, audio_s: Math.round(ex.audioBytes / 48_000), prompt: this.lastPrompt, interrupted: ex.interrupted, searches: ex.queries.size }));

    // Completeness check (as for typed answers): must-cover points Carol didn't say are added to the written
    // transcript under "More detail". Not spoken.
    if (ex.q && text && !ex.interrupted) {
      const req: ChatRequest = { message: ex.q, history: this.history.slice(-8, -2), profile: this.profile, language: this.t.lang, mode: 'voice', summary: this.summary, audience: this.t.audience, today: this.today };
      const stats: CheckStats = { input: 0, output: 0, cached: 0, tools: [], models: this.openai.models };
      const revised = await checkAnswer(this.env, req, text, ex.ctx, this.t.client, new AbortController().signal, stats);
      this.chargeOpenAI(stats);
      if (revised) {
        const all = withSources(await ex.ctx.allSources(), ex.web);
        this.toBrowser({ t: 'revise', n: ex.n, text: revised.text, added: revised.added, sources: all, sig: await signAnswer(this.env, ex.q, revised.text, all) });
      }
    }
    if (this.t.trace) this.toBrowser({ t: 'usage', gemini: this.gemini, openai: this.openai.models, rebuilds: this.rebuilds, searches: this.searches });
    this.toBrowser({ t: 'settled', n: ex.n });
  }

  /** Budget for OpenAI calls (check, compaction): the same units /api/chat charges. Per-model totals are in `openai`. */
  private chargeOpenAI(s: { input: number; output: number; cached: number }): void {
    void addUsage(this.env, this.t.client, 'tokens', Math.max(0, s.input - s.cached) + s.output * 4).catch(() => {});
  }

  private thinkingLevel(): string {
    return (this.thinking || this.env.GEMINI_THINKING || '').trim().toUpperCase();
  }

  /** Fast mode (no thinking, or MINIMAL): the only mode where tools can block. */
  private fastMode(): boolean {
    const t = this.thinkingLevel();
    return !t || t === 'MINIMAL';
  }

  // ---------------------------------------------------------------- compaction and fresh sessions

  private async compact(): Promise<void> {
    if (this.compacting || this.rebuildReason) return;
    let keepFrom = Math.max(this.covered, this.history.length - KEEP_RECENT);
    while (keepFrom > this.covered && this.history[keepFrom]?.role !== 'user') keepFrom--;
    const fold = this.history.slice(this.covered, keepFrom);
    // Nothing old enough to fold: a fresh session still drops earlier tool results.
    if (!fold.length) { this.rebuildReason = 'compact'; return; }
    this.compacting = true;
    const model = this.env.GEMINI_COMPACT_MODEL || this.env.COMPACT_MODEL || this.env.COUNSEL_MODEL;
    try {
      const res = await createResponse(this.env, compactRequest(this.summary, fold, model, this.t.client), {}, AbortSignal.timeout(20_000));
      const one: UsageStats = { input: 0, output: 0, cached: 0, models: this.openai.models };
      tally(one, model, res.usage);
      this.chargeOpenAI(one);
      const text = res.output.filter((o) => o.type === 'message')
        .flatMap((o) => ((o as { content?: { type: string; text?: string }[] }).content ?? []))
        .filter((c) => c.type === 'output_text').map((c) => c.text ?? '').join('').trim();
      if (text) {
        this.summary = text.slice(0, MAX_SUMMARY_CHARS);
        this.covered = keepFrom;
        this.rebuildReason = 'compact';
      }
    } catch (e) {
      console.log(JSON.stringify({ evt: 'compact_error', ...errorFacts(e) }));
    } finally {
      this.compacting = false;
    }
  }

  /** Quiet moment: Carol isn't speaking or looking something up, and the person isn't mid-sentence. */
  private idle(): boolean {
    return !this.ex && this.toolsPending === 0 && !this.inText.trim() && Date.now() - this.lastInputAt > 1500;
  }

  private async rebuild(): Promise<void> {
    if (this.swapping || this.ended) return;
    const reason = this.rebuildReason;
    this.swapping = true;
    const before = this.lastPrompt;
    if (this.ex) this.finish();   // dropped mid-answer: keep what was said
    const ok = await this.connect(true);
    this.swapping = false;
    if (!ok) {
      if (this.up && reason !== 'dropped') {   // the current session still works: try again later
        for (const m of this.buffered.splice(0)) this.upSendRaw(m);
        this.retryAt = Date.now() + 20_000;
        return;
      }
      return this.fail('upstream');
    }
    this.rebuildReason = '';
    this.rebuilds++;
    this.genHadToolCall = false;
    console.log(JSON.stringify({ evt: 'live_rebuild', reason, prompt_before: before, kept: this.history.length - this.covered }));
  }

  // ---------------------------------------------------------------- time, budgets, ending

  private activity(): void { this.lastActivity = Date.now(); }

  private async tick(): Promise<void> {
    if (this.ended) return;
    const elapsed = (Date.now() - this.started) / 1000;
    if (this.rebuildReason && this.rebuildReason !== 'dropped' && Date.now() > this.retryAt && this.idle()) void this.rebuild();
    if (this.ex && Date.now() - this.ex.startedAt > 90_000) this.finish();   // stuck: close it out
    if (elapsed - this.charged >= CHARGE_EVERY_S) await this.charge();
    if (elapsed >= MAX_VOICE_S) return this.end('limit');
    if ((Date.now() - this.lastActivity) / 1000 >= QUIET_END_S) return this.end('quiet');
  }

  /** Voice minutes, from the Worker's own clock (the same daily caps as GPT-Live voice). */
  private async charge(): Promise<void> {
    const total = Math.round(Math.min((Date.now() - this.started) / 1000, MAX_VOICE_S + 60));
    const add = total - this.charged;
    if (add <= 0) return;
    this.charged = total;
    await addUsage(this.env, this.t.client, 'voice_seconds', add).catch(() => {});
    const rows = await this.env.DB.prepare("SELECT client, voice_seconds AS used FROM usage_daily WHERE day = ? AND client IN (?, '*')")
      .bind(today(), this.t.client).all<{ client: string; used: number }>().catch(() => ({ results: [] as { client: string; used: number }[] }));
    const over = rows.results.some((r) => r.used >= (r.client === '*' ? optionalLimit(this.env.DAILY_GLOBAL_VOICE_MINUTES, 60) : Number(this.env.DAILY_CLIENT_VOICE_MINUTES) * 60));
    if (over) this.end('budget');
  }

  private async searchAllowed(): Promise<boolean> {
    if (this.env.GEMINI_SEARCH !== 'on') return false;
    const rows = await this.env.DB.prepare("SELECT client, searches AS used FROM usage_daily WHERE day = ? AND client IN (?, '*')")
      .bind(today(), this.t.client).all<{ client: string; used: number }>().catch(() => null);
    if (!rows) return false;
    return !rows.results.some((r) => r.used >= Number(r.client === '*' ? this.env.DAILY_GLOBAL_SEARCHES ?? 150 : this.env.DAILY_CLIENT_SEARCHES ?? 20));
  }

  private fail(code: string): void {
    this.toBrowser({ t: 'error', code });
    this.end(code);
  }

  end(reason: string): void {
    if (this.ended) return;
    this.toBrowser({ t: 'ended', reason });
    this.ended = true;
    if (this.timer) clearInterval(this.timer);
    try { this.up?.close(1000, 'ended'); } catch { /* closed */ }
    this.up = null;
    try { this.browser.close(1000, reason.slice(0, 60)); } catch { /* closed */ }
    const g = this.gemini;
    console.log(JSON.stringify({ evt: 'live_session_end', reason, seconds: Math.round((Date.now() - this.started) / 1000), exchanges: this.exchanges,
      rebuilds: this.rebuilds, searches: this.searches, gemini: g, openai: this.openai.models }));
    this.ctx.waitUntil((async () => {
      await this.settling.catch(() => {});
      await this.charge().catch(() => {});
      await this.env.DB.prepare('UPDATE voice_sessions SET ended = ? WHERE id = ?').bind(Date.now(), this.t.session).run().catch(() => {});
    })());
  }
}

function sumModality(details: { modality?: string; tokenCount?: number }[] | undefined, modality: string): number {
  return (details ?? []).filter((d) => d.modality === modality).reduce((n, d) => n + Number(d.tokenCount ?? 0), 0);
}
function sumOther(details: { modality?: string; tokenCount?: number }[] | undefined): number {
  return (details ?? []).filter((d) => d.modality !== 'AUDIO' && d.modality !== 'TEXT').reduce((n, d) => n + Number(d.tokenCount ?? 0), 0);
}

/** Tool sources keep their numbers (added detail cites them); web results follow, at most five. */
function withSources(tools: SourceRef[], web: SourceRef[]): SourceRef[] {
  return [...tools, ...web.slice(0, 5).map((s, i) => ({ ...s, id: `S${tools.length + i + 1}` }))];
}

export type { ProfileUpdate };
