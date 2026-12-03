import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { cardSpeech, spokenText, type Card } from '../shared/slides';
import { emptyProfile, type Audience, type ChatEvent, type ChatTurn, type Profile, type ProfileUpdate, type QuickReply } from '../shared/types';
import { ApiError, chat, checkAccessCode, getConfig, registerSpeech, setAccessCode, type AppConfig } from './api';
import { SpeechQueue, unlockAudio } from './audio';
import { Highlighter } from './highlight';
import { voicedWeight } from '../shared/speech';
import { strings } from './i18n';
import { Markdown, setMarkdownLabels } from './markdown';
import { SoundCheck } from './soundcheck';
import { VoiceBar } from './voicebar';
import { Welcome } from './welcome';
import { preparePhoto } from './photo';
import { applyUpdates, describeUpdate, inverseOf, isEmpty, profileGist } from './profile';
import { QuickReplies } from './replies';
import { ClearSheet, EmailSheet, InfoSheet, MenuSheet, NavContext, PrivacySheet, SummaryView, TranscriptView } from './sheets';
import {
  clearConversation, forgetEverything, memoryOnly, onErasedElsewhere, loadConversation, loadProfile, loadSettings, loadSummary, saveConversation, saveProfile, saveSettings, saveSummary,
  type Settings, type StoredMessage,
} from './store';
import { VoiceSession, type VoiceState } from './voice';
import { GeminiVoiceSession } from './gemini';

/** Menu screens: sheets stack over the chat; pages (summary, transcript) replace it. Back pops one level. */
type Layer = 'menu' | 'info' | 'privacy' | 'clear-new' | 'clear-forget' | 'summary' | 'transcript' | 'sound' | 'email';
const isPage = (l: Layer | undefined) => l === 'summary' || l === 'transcript';

interface UiMessage extends StoredMessage { status?: string; streaming?: boolean }
type Config = AppConfig;

const uid = () => crypto.randomUUID().slice(0, 8);
const now = () => new Date().toISOString();
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const Icon = {
  send: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" /></svg>,
  stop: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>,
  mic: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z" /></svg>,
  camera: <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 3 7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3zm3 15a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm0-2a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" /></svg>,
};

export function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [config, setConfig] = useState<Config | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const [profile, setProfile] = useState<Profile>(emptyProfile);
  const [loaded, setLoaded] = useState(false);
  const [messages, setMessages] = useState<UiMessage[]>(() => { const ms = loadConversation(); for (const m of ms) registerSpeech(m.speech); return ms; });
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [input, setInput] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [layers, setLayers] = useState<Layer[]>([]);
  const top = layers[layers.length - 1];
  // The control that opened each layer, so Back and Close return focus to it.
  const openers = useRef<(HTMLElement | null)[]>([]);
  // If the opener was re-created (e.g. after visiting a full page), find the same control by its text.
  const refocus = (el: HTMLElement | null | undefined) => setTimeout(() => {
    let target: HTMLElement | null | undefined = el?.isConnected ? el : null;
    if (!target && el?.textContent) {
      const text = el.textContent;
      target = [...document.querySelectorAll<HTMLElement>('dialog[open]:not(.covered) button, .topbar button')].find((b) => b.textContent === text);
    }
    (target ?? document.querySelector<HTMLElement>('dialog[open]:not(.covered) button, .topbar button[aria-haspopup]'))?.focus();
  }, 30);
  const open = (l: Layer) => {
    openers.current.push(document.activeElement as HTMLElement | null);
    setLayers((s) => (s.includes(l) ? s.slice(0, s.indexOf(l) + 1) : [...s, l]));
  };
  const back = () => { refocus(openers.current.pop()); setLayers((s) => s.slice(0, -1)); };
  const closeAll = () => { refocus(openers.current[0]); openers.current = []; setLayers([]); };
  const [speaking, setSpeaking] = useState<string | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceState | null>(null);
  const [userCaption, setUserCaption] = useState('');
  const [voiceFrom, setVoiceFrom] = useState(0);   // messages before this index belong to the typed chat
  const [muted, setMuted] = useState(false);
  const [notice, setNotice] = useState('');
  const [noticeSound, setNoticeSound] = useState(false);   // offer the sound check with the notice
  const [started, setStarted] = useState(() => sessionStorage.getItem('mg.started') === '1' || loadConversation().length > 0);
  const [announce, setAnnounce] = useState('');
  const [openSources, setOpenSources] = useState<string | null>(null);

  const t = strings[settings.lang];
  const lang = settings.lang;
  const audience: Audience = settings.audience ?? 'self';
  const counselor = audience === 'counselor';
  const abortRef = useRef<AbortController | null>(null);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const messagesRef = useRef(messages);
  const summaryRef = useRef(loadSummary());   // older messages folded into a summary (sent instead of them)
  messagesRef.current = messages;
  const voiceRef = useRef<VoiceSession | GeminiVoiceSession | null>(null);
  const [voiceKind, setVoiceKind] = useState<'openai' | 'gemini'>('openai');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const speech = useMemo(() => new SpeechQueue((s) => {
    setSpeaking(s.speaking ? s.messageId : null);
    if (s.failed) { setNotice(strings[loadSettings().lang].speechFailed); setNoticeSound(true); }
    else if (s.mismatch) setNotice(strings[loadSettings().lang].spokenMismatch);
  }), []);
  const highlighter = useMemo(() => new Highlighter(), []);

  // ---------------------------------------------------------------- startup
  useEffect(() => {
    getConfig().then((c) => {
      setConfig(c);
      if (c.accessCodeRequired) {
        if (!settings.access) setNeedsCode(true);
        else checkAccessCode(settings.access).then((ok) => { if (ok) setAccessCode(settings.access); else setNeedsCode(true); });
      }
    }).catch(() => setConfig({ preview: true, accessCodeRequired: false }));   // unknown environment: keep the test warning
    loadProfile(memoryOnly(settings)).then((p) => { setProfile(p); setLoaded(true); });
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dataset.size = String(settings.size);
    saveSettings(settings);
  }, [settings]);

  useEffect(() => { saveConversation(messages.filter((m) => !m.streaming), settings.shared); }, [messages, settings.shared]);

  // Chat view: follow the conversation as Carol writes, unless the person has scrolled up to read.
  // Only the person's own scrolling (wheel, touch, keys, scrollbar) changes whether we follow; scroll events
  // caused by the page growing or by our own scrolling do not.
  useEffect(() => {
    const check = () => requestAnimationFrame(() => {
      stick.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160;
    });
    const events = ['wheel', 'touchmove', 'keyup', 'pointerup'] as const;
    for (const e of events) window.addEventListener(e, check, { passive: true });
    return () => { for (const e of events) window.removeEventListener(e, check); };
  }, []);
  // While an answer is read aloud, the highlight decides what to show (see below), so we don't jump to the end.
  useEffect(() => {
    if (started && !isPage(top) && stick.current && !speaking) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [messages, replies, busy, top, speaking, started]);

  // Highlight the paragraph and word being read aloud, keeping the paragraph in view unless the person scrolled away.
  useEffect(() => {
    if (!speaking) { highlighter.clear(); return; }
    let raf = 0;
    const tick = () => {
      const el = document.querySelector<HTMLElement>(`[data-msg="${speaking}"]`);
      highlighter.update(el, speech.playback(), speaking, stick.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); highlighter.clear(); };
  }, [speaking]);

  setMarkdownLabels({ source: t.sourceLabel, table: t.tableLabel, readCard: t.readCard, stopCard: t.stopReading, more: t.moreDetails });

  const updateSettings = (s: Partial<Settings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...s };
      if (s.shared !== undefined && s.shared !== prev.shared && next.audience !== 'counselor') {
        // Moving between shared and private mode: carry the profile over, then store it the new way.
        void saveProfile(profileRef.current, next.shared);
        if (next.shared) void forgetEverything().then(() => saveProfile(profileRef.current, true));
      }
      if (s.sound === false) speech.stop();
      return next;
    });
  };

  const persistProfile = useCallback((p: Profile) => {
    setProfile(p);
    void saveProfile(p, memoryOnly(settings));
  }, [settings.shared, settings.audience]);

  const patchMessage = (id: string, f: (m: UiMessage) => UiMessage) => setMessages((ms) => ms.map((m) => (m.id === id ? f(m) : m)));

  // ---------------------------------------------------------------- sending
  const send = useCallback(async (text: string, opts: { mode?: 'text' | 'voice'; image?: string | null; onText?: (soFar: string, final?: boolean) => void } = {}): Promise<string> => {
    const message = text.trim();
    const image = opts.image ?? null;
    if (!message && !image) return '';
    const mode = opts.mode ?? 'text';
    abortRef.current?.abort();
    speech.stop();
    const abort = new AbortController();
    abortRef.current = abort;
    // Send the summary of older messages (if any) plus the messages after it, word for word.
    const finished = messagesRef.current.filter((m) => !m.error && !m.streaming && m.text);
    const after = summaryRef.current ? finished.findIndex((m) => m.id === summaryRef.current!.through) + 1 : 0;
    if (summaryRef.current && after === 0) summaryRef.current = null;   // summary no longer matches: send everything
    const sent = finished.slice(after);
    const history: ChatTurn[] = sent.map((m) => ({ role: m.role, text: m.text }));
    const summary = summaryRef.current?.text;
    const userMsg: UiMessage = { id: uid(), role: 'user', text: message || (lang === 'es' ? '(Foto adjunta)' : '(Photo attached)'), imageNote: !!image, at: now() };
    const carol: UiMessage = { id: uid(), role: 'assistant', text: '', streaming: true, status: t.thinking, at: now() };
    setMessages((ms) => [...ms.map((m) => (m.streaming ? { ...m, streaming: false, status: undefined } : m)), userMsg, carol]);
    setReplies([]);
    setNotice('');
    setNoticeSound(false);
    setBusy(true);
    setAnnounce(t.thinking);
    stick.current = true;
    const readAloud = mode === 'text' && settings.sound;
    let answer = '';
    let started = false;
    try {
      await chat({ message, history, summary, profile: profileRef.current, language: lang, mode, image: image ?? undefined, today: localToday(), audience }, (e: ChatEvent) => {
        switch (e.type) {
          case 'status': patchMessage(carol.id, (m) => ({ ...m, status: e.text })); setAnnounce(e.text); break;
          case 'text':
            answer += e.delta;
            if (readAloud) { if (!started) { speech.begin(carol.id, lang); started = true; } speech.feed(answer, false); }
            patchMessage(carol.id, (m) => ({ ...m, text: answer, status: undefined }));
            opts.onText?.(answer);
            break;
          case 'reset':
            answer = '';
            if (readAloud && started) speech.reset();
            patchMessage(carol.id, (m) => ({ ...m, text: '' }));
            opts.onText?.('');
            break;
          case 'profile': {
            let p = profileRef.current;
            const noted: NonNullable<StoredMessage['noted']> = [];
            for (const u of e.updates) {
              noted.push({ label: describeUpdate(u), undo: inverseOf(p, u) });
              p = applyUpdates(p, [u]);
            }
            profileRef.current = p;
            persistProfile(p);
            patchMessage(carol.id, (m) => ({ ...m, noted: [...(m.noted ?? []), ...noted] }));
            break;
          }
          case 'answered': opts.onText?.(answer, true); break;
          case 'revise':   // the same answer with must-cover detail added (not spoken)
            answer = e.text;
            if (readAloud && started) speech.feed(answer, false);
            patchMessage(carol.id, (m) => ({ ...m, text: answer }));
            break;
          case 'sources': patchMessage(carol.id, (m) => ({ ...m, sources: e.sources })); break;
          case 'speech': registerSpeech(e.items); patchMessage(carol.id, (m) => ({ ...m, speech: [...(m.speech ?? []), ...e.items] })); break;
          case 'summary': {
            const last = sent[e.covered - 1];
            if (last) { summaryRef.current = { text: e.text, through: last.id }; saveSummary(summaryRef.current, loadSettings().shared); }
            break;
          }
          case 'suggestions': setReplies(e.items); break;
          case 'signed': patchMessage(carol.id, (m) => ({ ...m, sig: e.sig, q: message })); break;
          case 'error': throw new ApiError(500, e.code, e.message);
          case 'done': break;
        }
      }, abort.signal);
      if (readAloud && started) speech.feed(answer, true);
      patchMessage(carol.id, (m) => ({ ...m, streaming: false, status: undefined }));
      // In a voice conversation Carol is already saying it; announcing it too would talk over her.
      setAnnounce(mode === 'voice' ? '' : spokenText(answer, lang).slice(0, 1200));
      return answer;
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        patchMessage(carol.id, (m) => ({ ...m, streaming: false, status: undefined }));
        return answer;
      }
      if (readAloud && started) speech.feed(answer, true);   // finish reading what arrived
      let msg = t.errorGeneric;
      if (err instanceof ApiError) {
        if (err.status === 401 || err.code === 'access_code') { setNeedsCode(true); msg = t.gateWrong; }
        else if (err.status === 429 || err.code.startsWith('budget') || err.code === 'rate_limited') msg = t.errorLimit;
        else if (err.code.startsWith('visit')) msg = t.errorVisit;
      } else if (err instanceof TypeError) msg = t.errorOffline;
      patchMessage(carol.id, (m) => ({ ...m, text: answer ? `${answer}\n\n${msg}` : msg, error: !answer, streaming: false, status: undefined }));
      setAnnounce(msg);
      throw err;
    } finally {
      if (abortRef.current === abort) { abortRef.current = null; setBusy(false); }
    }
  }, [lang, settings.sound, t, persistProfile, audience]);

  const submit = (e?: Event) => {
    e?.preventDefault();
    unlockAudio();
    if (busy && !input.trim() && !photo) { abortRef.current?.abort(); speech.stop(); return; }
    const text = input;
    const image = photo;
    setInput('');
    setPhoto(null);
    if (inputRef.current) inputRef.current.style.height = '';
    send(text, { image }).catch(() => {});
    inputRef.current?.focus();
  };

  const retry = (id: string) => {
    const i = messages.findIndex((m) => m.id === id);
    const prevUser = messages.slice(0, i).reverse().find((m) => m.role === 'user');
    if (!prevUser) return;
    setMessages((ms) => ms.filter((m) => m.id !== id && m.id !== prevUser.id));
    setTimeout(() => send(prevUser.text).catch(() => {}), 0);
  };

  const undoNote = (msgId: string, index: number) => {
    const m = messages.find((x) => x.id === msgId);
    const note = m?.noted?.[index];
    if (!note || note.undone) return;
    persistProfile(applyUpdates(profileRef.current, note.undo));
    patchMessage(msgId, (x) => ({ ...x, noted: x.noted?.map((n, i) => (i === index ? { ...n, undone: true } : n)) }));
  };

  const readAloud = (m: { id: string; text: string }) => {
    unlockAudio();
    if (speaking === m.id) { speech.stop(); return; }
    speech.begin(m.id, lang);
    speech.feed(m.text, true);
  };

  const pickPhoto = async (f: File | undefined) => {
    if (!f) return;
    try { setPhoto(await preparePhoto(f)); } catch { setNotice(lang === 'es' ? 'No se pudo usar esa foto.' : "That photo couldn't be used."); }
    if (fileRef.current) fileRef.current.value = '';
  };

  // ---------------------------------------------------------------- voice
  // Which voice conversation: the server's choice, or ?voice=gemini|openai where the server allows switching (preview).
  const voiceBackend = (): 'openai' | 'gemini' => {
    const asked = new URLSearchParams(location.search).get('voice');
    if (config?.voice?.switchable && (asked === 'gemini' || asked === 'openai')) return asked;
    return config?.voice?.backend ?? 'openai';
  };

  const startVoice = () => {
    unlockAudio();
    speech.stop();
    abortRef.current?.abort();
    setUserCaption(''); liveRef.current = null;
    setVoiceFrom(messagesRef.current.length);
    setMuted(false);
    const kind = voiceBackend();
    setVoiceKind(kind);
    if (kind === 'gemini') { startGemini(); return; }
    const v = new VoiceSession(lang, {
      onState: (s) => { setVoiceState(s === 'ended' ? null : s); if (s === 'ended') voiceRef.current = null; },
      onCaption: (who, text, info) => (who === 'user' ? setUserCaption(text) : onCarolSaid(text, info)),
      delegate: (text, onText) => { setUserCaption(''); return send(text, { mode: 'voice', onText }); },
      onError: (kind) => {
        setNotice({ mic: t.voiceNoMic, budget: t.voiceBudget, busy: t.voiceBusy, unavailable: t.voiceUnavailable }[kind]);
        setNoticeSound(kind === 'mic');
      },
      onQuiet: (warn) => setNotice(warn ? t.voiceQuietWarn : ''),
      onAutoEnd: (reason) => setNotice(reason === 'quiet' ? t.voiceEndedQuiet : reason === 'limit' ? t.voiceEndedLimit : t.voiceEndedHidden),
    }, audience);
    voiceRef.current = v;
    void v.start();
  };
  // Gemini voice: Carol talks with the person herself. Each exchange becomes the person's message and Carol's, shown
  // as she speaks; when she finishes, her message gets its sources and signature (for email), and the completeness
  // check may add written detail.
  const exchanges = useRef(new Map<number, { user?: string; carol?: string; noted?: NonNullable<StoredMessage['noted']> }>());
  const startGemini = () => {
    exchanges.current = new Map();
    const entry = (n: number) => { let e = exchanges.current.get(n); if (!e) { e = {}; exchanges.current.set(n, e); } return e; };
    const v = new GeminiVoiceSession(lang, {
      onState: (s) => { setVoiceState(s === 'ended' ? null : s); if (s === 'ended') voiceRef.current = null; },
      onCaption: (who, text, info) => {
        if (who === 'user') { setUserCaption(text); return; }
        if (!info || !text.trim()) return;
        const e = entry(info.utterance);
        if (e.carol) { const id = e.carol; patchMessage(id, (m) => (m.live ? { ...m, text } : m)); return; }
        const id = uid();
        e.carol = id;
        setMessages((ms) => [...ms, { id, role: 'assistant', text, live: true, at: now(), noted: e.noted }]);
      },
      onUserTurn: (n, text) => {
        const e = entry(n);
        if (e.user) { const id = e.user; patchMessage(id, (m) => ({ ...m, text })); return; }
        if (!text.trim()) return;
        const id = uid();
        e.user = id;
        setUserCaption('');
        setMessages((ms) => [...ms, { id, role: 'user', text, at: now() }]);
      },
      onTurn: (n, turn) => {
        const e = entry(n);
        if (!turn.text.trim()) return;
        // Signed answers become ordinary messages (sources, email); the greeting and cut-off replies stay as said.
        const final = { text: turn.text, sources: turn.sources.length ? turn.sources : undefined, sig: turn.sig, q: turn.sig ? turn.q : undefined, live: !turn.sig };
        if (e.carol) { const id = e.carol; patchMessage(id, (m) => ({ ...m, ...final, noted: e.noted ?? m.noted })); return; }
        const id = uid();
        e.carol = id;
        setMessages((ms) => [...ms, { id, role: 'assistant', at: now(), noted: e.noted, ...final }]);
      },
      onRevise: (n, r) => {
        const id = exchanges.current.get(n)?.carol;
        if (id) patchMessage(id, (m) => ({ ...m, text: r.text, sources: r.sources, sig: r.sig || m.sig, live: false }));
      },
      onProfile: (n, updates) => {
        let p = profileRef.current;
        const noted: NonNullable<StoredMessage['noted']> = [];
        for (const u of updates) { noted.push({ label: describeUpdate(u), undo: inverseOf(p, u) }); p = applyUpdates(p, [u]); }
        profileRef.current = p;
        persistProfile(p);
        const e = entry(n);
        e.noted = [...(e.noted ?? []), ...noted];
        if (e.carol) { const id = e.carol; patchMessage(id, (m) => ({ ...m, noted: e.noted })); }
      },
      onError: (kind) => {
        setNotice({ mic: t.voiceNoMic, budget: t.voiceBudget, busy: t.voiceBusy, unavailable: t.voiceUnavailable }[kind]);
        setNoticeSound(kind === 'mic');
      },
      onQuiet: (warn) => setNotice(warn ? t.voiceQuietWarn : ''),
      onAutoEnd: (reason) => setNotice(reason === 'quiet' ? t.voiceEndedQuiet : reason === 'limit' ? t.voiceEndedLimit : t.voiceEndedHidden),
      context: () => {
        const finished = messagesRef.current.filter((m) => !m.error && !m.streaming && m.text);
        const after = summaryRef.current ? finished.findIndex((m) => m.id === summaryRef.current!.through) + 1 : 0;
        const history: ChatTurn[] = finished.slice(Math.max(0, after)).map((m) => ({ role: m.role, text: m.text }));
        return { profile: profileRef.current, history, summary: after > 0 ? summaryRef.current?.text : undefined, today: localToday() };
      },
    }, audience);
    voiceRef.current = v;
    void v.start();
  };

  // What Carol says on her own in a voice conversation (her greeting, short replies) joins the conversation as she
  // says it. The written answer she reads is already there (revealed as she speaks, below); fillers while an answer
  // is being prepared are left out, since the status line covers them.
  const liveRef = useRef<{ utterance: number; id: string } | null>(null);
  const onCarolSaid = (text: string, info?: { utterance: number; reading: boolean; filler: boolean }) => {
    if (!info || info.reading || info.filler || !text.trim()) return;
    if (liveRef.current?.utterance === info.utterance) { const id = liveRef.current.id; patchMessage(id, (m) => ({ ...m, text })); return; }
    const id = uid();
    liveRef.current = { utterance: info.utterance, id };
    setMessages((ms) => [...ms, { id, role: 'assistant', text, live: true, at: now() }]);
  };

  // Reveal the answer Carol is reading in step with her voice: earlier steps stay, the current step's words appear as
  // she says them, later steps are not shown yet. Extra details, sources and citations appear once a step is said.
  const voiceAnswerId = voiceState && voiceKind === 'openai' ? [...messages.slice(voiceFrom)].reverse().find((m) => m.role === 'assistant' && !m.live)?.id ?? null : null;
  const voiceStateRef = useRef(voiceState);
  voiceStateRef.current = voiceState;
  useEffect(() => {
    if (!voiceAnswerId) return;
    let raf = 0;
    let lastWord: Element | null = null;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = document.querySelector<HTMLElement>(`[data-msg="${voiceAnswerId}"]`);
      if (!el) return;
      const p = voiceRef.current?.progress() ?? null;
      const msg = messagesRef.current.find((m) => m.id === voiceAnswerId);
      const steps = [...el.querySelectorAll<HTMLElement>('.step')];
      const last = Math.max(-1, ...steps.map((st) => Number(st.dataset.p ?? -1)));
      const waiting = !p && (msg?.streaming || voiceStateRef.current !== 'listening');
      const done = (!p && !waiting) || (p && p.step >= last && p.progress >= 1);
      el.classList.toggle('revealing', !done);
      if (done) el.removeAttribute('aria-busy'); else el.setAttribute('aria-busy', 'true');   // still being said
      el.classList.toggle('waiting', !!waiting);
      if (done) return;
      const cur = p ? p.step : -1;
      for (const st of steps) {
        const n = st.dataset.p === undefined ? (cur < 0 ? Infinity : -1) : Number(st.dataset.p);
        st.classList.toggle('past', n < cur);
        st.classList.toggle('current', n === cur);
        st.classList.toggle('future', n > cur);
        if (n !== cur) continue;
        const words = [...st.querySelectorAll<HTMLElement>('.w')];
        const total = words.reduce((a, w) => a + voicedWeight(w.textContent ?? ''), 0);
        let at = 0;
        let said: Element | null = null;
        for (const w of words) {
          const on = at <= p!.progress * total;
          w.classList.toggle('said', on);
          if (on) said = w;
          at += voicedWeight(w.textContent ?? '');
        }
        st.classList.toggle('complete', words.every((w) => w.classList.contains('said')));
        // Keep the words being said in view, above the voice controls, unless the person scrolled away.
        if (said && said !== lastWord && stick.current) {
          lastWord = said;
          const r = said.getBoundingClientRect();
          const bar = document.querySelector('.voice-bar')?.getBoundingClientRect().top ?? window.innerHeight;
          if (r.bottom > bar - 12) window.scrollBy({ top: r.bottom - bar + 48 });
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      // Voice ended (or a new answer began): show this answer in full.
      const done = document.querySelector(`[data-msg="${voiceAnswerId}"]`);
      done?.classList.remove('revealing', 'waiting');
      done?.removeAttribute('aria-busy');
    };
  }, [voiceAnswerId]);

  // "Read this card": cards are shown, not read with their step; this reads one on request (tables with labels).
  const readCard = (card: Card, key: string) => {
    unlockAudio();
    if (speaking === key) { speech.stop(); return; }
    speech.begin(key, lang);
    speech.feed(cardSpeech(card), true);
  };
  const cardReading = (prefix: string) => ({ onRead: readCard, reading: speaking, prefix });

  // Citations: open the answer's sources and move to the cited one; "Back to the answer" returns to the citation.
  const citeFrom = useRef<HTMLElement | null>(null);
  const [cited, setCited] = useState<string | null>(null);
  const showSource = (msgId: string, src: string) => {
    citeFrom.current = document.activeElement as HTMLElement | null;
    setOpenSources(msgId);
    setCited(`${msgId}-${src}`);
    setTimeout(() => document.getElementById(`src-${msgId}-${src}`)?.focus(), 30);
  };
  const backToCitation = () => { setCited(null); citeFrom.current?.focus(); };

  const endVoice = () => { voiceRef.current?.end(); voiceRef.current = null; setVoiceState(null); };
  useEffect(() => () => voiceRef.current?.end(), []);
  // Erased in another tab: this tab's copy is gone too. Reload to a clean start.
  useEffect(() => onErasedElsewhere(() => { voiceRef.current?.end(); location.reload(); }), []);

  // ---------------------------------------------------------------- conversation management
  const newConversation = () => {
    abortRef.current?.abort(); speech.stop(); endVoice();
    clearConversation(); summaryRef.current = null; setMessages([]); setReplies([]); closeAll();
    // In counselor mode the noted facts are the client's: the next client starts with nothing.
    if (counselor) { const empty = emptyProfile(); profileRef.current = empty; setProfile(empty); void saveProfile(empty, true); }
  };
  /** Switch between helping oneself and counseling a client. Starts a new conversation with the right profile. */
  const setAudience = (next: Audience) => {
    abortRef.current?.abort(); speech.stop(); endVoice();
    clearConversation(); summaryRef.current = null; setMessages([]); setReplies([]);
    updateSettings({ audience: next });
    if (next === 'counselor') { const empty = emptyProfile(); profileRef.current = empty; setProfile(empty); void saveProfile(empty, true); }
    else void loadProfile(settings.shared).then((p) => { profileRef.current = p; setProfile(p); });
  };
  const forgetAll = async () => {
    abortRef.current?.abort(); speech.stop(); endVoice();
    let erased = true;
    try {
      await forgetEverything();
    } catch {
      erased = false;
      setNotice(t.forgetFailed);
    }
    summaryRef.current = null;
    setProfile(emptyProfile()); profileRef.current = emptyProfile();
    setMessages([]); setReplies([]); closeAll();
    // The next person starts at the first welcome page (forgetEverything cleared the "welcome seen" mark).
    // If erasing failed, stay here so the notice explaining what to do is visible.
    if (erased) { setNotice(''); setStarted(false); window.scrollTo(0, 0); }
  };
  const askNew = () => { if (messages.some((m) => m.role === 'user')) open('clear-new'); else newConversation(); };

  // ---------------------------------------------------------------- render
  if (needsCode) return <Gate t={t} onOk={(code) => { setAccessCode(code); updateSettings({ access: code }); setNeedsCode(false); }} />;

  // Treat the app as a test version until the server says otherwise, so a slow or failed config request never
  // hides the warning.
  const preview = config ? config.preview : true;

  /** Leave the welcome screen (once per visit). */
  const begin = () => { sessionStorage.setItem('mg.started', '1'); setStarted(true); };

  const returning = !counselor && loaded && !messages.length && !isEmpty(profile);
  const greeting = counselor ? t.greetingCounselor : returning ? t.greetingBack.replace('{name}', profile.name ? `, ${profile.name}` : '').replace('{facts}', profileGist(profile, lang)) : t.greeting;

  const titles: Record<Layer, string> = {
    menu: t.menuTitle, info: counselor ? t.myInfoCounselor : t.infoTitle, privacy: t.privacy, 'clear-new': counselor ? t.clearClientTitle : t.clearNewTitle, 'clear-forget': t.clearForgetTitle,
    summary: t.summaryTitle, transcript: t.transcriptTitle, sound: t.soundTitle, email: t.emailTitle,
  };
  const navFor = (i: number) => ({
    back: i > 0 ? back : null,
    backLabel: i > 0 ? t.backTo.replace('{x}', titles[layers[i - 1]!]) : '',
    backText: t.back,
    closeAll,
    covered: i < layers.length - 1,
  });
  if (top === 'summary' || top === 'transcript') {
    return (
      <div class="app">
        <NavContext.Provider value={navFor(layers.length - 1)}>
          {top === 'summary'
            ? <SummaryView t={t} lang={lang} profile={profile} messages={messages} onBack={back} />
            : <TranscriptView t={t} lang={lang} greeting={greeting} messages={messages} onBack={back} onEmail={config?.email ? () => open('email') : undefined} />}
        </NavContext.Provider>
      </div>
    );
  }
  const sheetFor = (l: Layer) => {
    switch (l) {
      case 'menu':
        return (
          <MenuSheet t={t} settings={settings} onSettings={updateSettings} onClose={back} audience={audience} onAudience={setAudience}
            onInfo={() => open('info')} onSummary={() => open('summary')} onTranscript={() => open('transcript')}
            onEmail={config?.email ? () => open('email') : undefined}
            onNew={askNew} onForget={() => open('clear-forget')} onPrivacy={() => open('privacy')}
            onSoundCheck={() => open('sound')} />
        );
      case 'info':
        return (
          <InfoSheet t={t} profile={profile} counselor={counselor} onClose={back} onForget={() => open('clear-forget')}
            onRemove={(u: ProfileUpdate) => persistProfile(applyUpdates(profile, [u]))} onReplace={(p) => persistProfile(p)} />
        );
      case 'clear-new':
      case 'clear-forget':
        return (
          <ClearSheet t={t} lang={lang} kind={l === 'clear-new' ? 'new' : 'forget'} counselor={counselor} greeting={greeting} messages={messages}
            onView={() => open('transcript')} onEmail={config?.email ? () => open('email') : undefined} onClose={back}
            onConfirm={() => { if (l === 'clear-new') newConversation(); else void forgetAll(); }} />
        );
      case 'email':
        return <EmailSheet t={t} lang={lang} audience={audience} from={config?.email?.from ?? ''} messages={messages} onClose={back} />;
      case 'privacy':
        return <PrivacySheet t={t} lang={lang} dataRelease={config?.dataRelease?.id} voiceGemini={voiceBackend() === 'gemini'} onClose={back} />;
      case 'sound':
        return (
          <SoundCheck t={t} onClose={back} />
        );
      default:
        return null;
    }
  };

  if (!started) {
    return (
      <>
        <Welcome t={t} lang={lang} preview={preview} audience={settings.audience}
          onAudience={(a) => { if (a !== audience) setAudience(a); else updateSettings({ audience: a }); }}
          onLang={() => updateSettings({ lang: lang === 'en' ? 'es' : 'en' })}
          onTalk={() => { begin(); startVoice(); }}
          onType={() => {
            // Typing is the quiet choice: answers aren't read aloud unless the person has turned that on (or taps Read aloud).
            if (!settings.soundSet) updateSettings({ sound: false });
            begin(); setTimeout(() => inputRef.current?.focus(), 50);
          }}
          onPrivacy={() => open('privacy')} />
        {layers.map((l, i) => <NavContext.Provider key={l} value={navFor(i)}>{sheetFor(l)}</NavContext.Provider>)}
      </>
    );
  }

  const chips: QuickReply[] = messages.length ? replies
    : (counselor ? t.startersCounselor : returning ? [t.continue, t.startFresh] : t.starters).map((label) => ({ label, kind: 'send' as const }));
  const onReply = (text: string, r: QuickReply) => {
    unlockAudio();
    if (r.kind === 'email') { open(config?.email ? 'email' : 'transcript'); return; }
    if (!messages.length && returning && r.label === t.startFresh) { void forgetAll(); return; }
    if (!messages.length && returning && r.label === t.continue) {
      setMessages([{ id: uid(), role: 'assistant', text: lang === 'es' ? '¿En qué le puedo ayudar hoy?' : 'What would you like help with today?', at: now() }]);
      inputRef.current?.focus();
      return;
    }
    send(text).catch(() => {});
  };

  const latestAnswerId = [...messages].reverse().find((m) => m.role === 'assistant' && !m.live && !m.error)?.id ?? null;
  const carolBubble = (m: UiMessage, speakable: boolean) => (m.live ? (
    <div class="bubble live" data-msg={m.id}><span class="visually-hidden">Carol: </span><p>{m.text}</p></div>
  ) : (
    <div class="bubble" data-msg={m.id}>
      <span class="visually-hidden">Carol: </span>
      {m.text ? <Markdown text={m.text} slides speakable={speakable} onCite={(id) => showSource(m.id, id)} read={m.streaming || voiceState ? undefined : cardReading(m.id)} /> : null}
      {m.status && <p class="status"><span class="dots">{m.status}</span></p>}
      {m.error && <p class="error-note">{m.text ? '' : t.errorGeneric}</p>}
      {m.noted?.length ? (
        <div class="noted"><span>{t.noted}</span>
          {m.noted.map((n, i) => (n.undone ? null : (
            <span key={i} class="tag">{n.label} <button type="button" class="linklike" aria-label={`${t.undo}: ${n.label}`} onClick={() => undoNote(m.id, i)}>{t.undo}</button></span>
          )))}
        </div>
      ) : null}
      {m.sources?.length ? (
        <details class="sources" open={openSources === m.id} onToggle={(e) => setOpenSources((e.target as HTMLDetailsElement).open ? m.id : null)}>
          <summary>{t.sources} ({m.sources.length})</summary>
          <ol>{m.sources.map((s) => (
            <li key={s.id} value={Number(s.id.slice(1))} id={`src-${m.id}-${s.id}`} tabIndex={-1}>
              <a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a>
              <span class="meta"> — {s.publisher}{s.year ? `, ${s.year}` : ''}{s.date ? ` (${s.date})` : ''}</span>
              {cited === `${m.id}-${s.id}` && <> <button type="button" class="linklike back-cite" onClick={backToCitation}>{t.backToAnswer}</button></>}
            </li>
          ))}</ol>
        </details>
      ) : null}
      {!m.streaming && m.text && (
        <div class="msg-tools">
          {!m.error && !voiceState && m.id === latestAnswerId && <button type="button" class="btn quiet" aria-pressed={speaking === m.id} onClick={() => readAloud(m)}>{speaking === m.id ? t.stopReading : t.readAloud}</button>}
          {m.error && <button type="button" class="btn" onClick={() => retry(m.id)}>{t.retry}</button>}
        </div>
      )}
    </div>
  ));

  return (
    <div class="app">
      <a class="skip-link" href={voiceState ? '#voice-title' : '#composer-input'}>{t.skip}</a>
      <header class="topbar">
        <h1>{t.appName}<span class="tagline">: {t.tagline}</span></h1>
        <button type="button" aria-haspopup="dialog" onClick={() => open('menu')}>{t.menu}</button>
      </header>
      

      <main id="main">
        {(
          <>
          <ol class="conversation" aria-label={lang === 'es' ? 'Conversación' : 'Conversation'}>
            {!voiceState && !messages.some((m) => m.live) && <li class="msg carol"><span class="avatar" aria-hidden="true">C</span><div class="bubble"><Markdown text={greeting} /></div></li>}
            {messages.map((m) => (m.role === 'user'
              ? <li key={m.id} class="msg user"><div class="bubble"><span class="visually-hidden">{t.youSaid}: </span>{m.text}</div></li>
              : <li key={m.id} class="msg carol"><span class="avatar" aria-hidden="true">C</span>{carolBubble(m, speaking === m.id || m.id === voiceAnswerId)}</li>))}
          </ol>
          </>
        )}
        {!busy && chips.length > 0 && !voiceState && <QuickReplies replies={chips} t={t} lang={lang} onSend={onReply} onEmail={config?.email ? () => open('email') : undefined} label={t.suggestionsLabel} />}
        {notice && (
          <p class="notice" role="status">{notice}{' '}
            {noticeSound && <button type="button" class="linklike" onClick={() => open('sound')}>{t.checkSound}</button>}
          </p>
        )}
        <div ref={endRef} style={{ height: '1em' }} />
      </main>

      <div class="visually-hidden" aria-live="polite" aria-atomic="true">{announce}</div>

      {voiceState && <VoiceBar t={t} state={voiceState} userCaption={userCaption} muted={muted}
        onMute={() => { voiceRef.current?.setMuted(!muted); setMuted(!muted); }} onEnd={endVoice} onStop={() => voiceRef.current?.stopSpeaking()} />}

      {!voiceState && <div class="composer" role="region" aria-label={t.inputLabel}>
        {photo && (
          <div class="photo-chip">
            <img src={photo} alt="" />
            <span>{lang === 'es' ? 'Foto lista para enviar' : 'Photo ready to send'}</span>
            <button type="button" class="linklike" onClick={() => setPhoto(null)}>{t.remove}</button>
          </div>
        )}
        <form onSubmit={submit}>
          <button type="button" class="icon-btn" aria-label={t.photo} title={t.photo} onClick={() => fileRef.current?.click()}>{Icon.camera}</button>
          <input ref={fileRef} type="file" accept="image/*" class="visually-hidden" tabIndex={-1} aria-hidden="true" onChange={(e) => pickPhoto((e.target as HTMLInputElement).files?.[0])} />
          <label for="composer-input" class="visually-hidden">{t.inputLabel}</label>
          <textarea id="composer-input" ref={inputRef} rows={1} value={input} placeholder={t.inputPlaceholder} enterkeyhint="send"
            onInput={(e) => { const el = e.target as HTMLTextAreaElement; setInput(el.value); el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px`; }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
              if (e.key === 'Escape') speech.stop();
            }} />
          {busy && !input.trim() && !photo
            ? <button type="submit" class="icon-btn send" aria-label={lang === 'es' ? 'Detener' : 'Stop'}>{Icon.stop}</button>
            : <button type="submit" class="icon-btn send" aria-label={t.send}>{Icon.send}</button>}
        </form>
        <div class="row2">
          <button type="button" class="talk-btn" onClick={startVoice}>{Icon.mic}{t.talk}</button>
        </div>
      </div>}

      {layers.map((l, i) => <NavContext.Provider key={l} value={navFor(i)}>{sheetFor(l)}</NavContext.Provider>)}
    </div>
  );
}

function Gate(props: { t: (typeof strings)['en']; onOk: (code: string) => void }) {
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState(false);
  return (
    <main class="app gate">
      <h1>{props.t.gateTitle}</h1>
      <p>{props.t.gateIntro}</p>
      <form class="stack" onSubmit={async (e) => {
        e.preventDefault();
        const ok = await checkAccessCode(code.trim());
        if (ok) props.onOk(code.trim()); else setWrong(true);
      }}>
        <label class="field"><span>{props.t.gateLabel}</span>
          <input value={code} autocomplete="off" autocapitalize="off" spellcheck={false} aria-invalid={wrong} aria-describedby={wrong ? 'gate-err' : undefined}
            onInput={(e) => setCode((e.target as HTMLInputElement).value)} />
        </label>
        {wrong && <p id="gate-err" class="error-note" role="alert">{props.t.gateWrong}</p>}
        <button type="submit" class="btn primary">{props.t.gateButton}</button>
      </form>
    </main>
  );
}
