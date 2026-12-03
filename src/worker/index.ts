// MediCarol Worker: API routes. Static assets (the web app) are served by Workers Static Assets.
// Privacy: request and response bodies are never logged. Logs contain only route, status, timings and counts.

import { runCounselor } from './agent/run';
import type { Env } from './env';
import { addUsage, checkAccess, checkBudget, optionalLimit, checkKeyProfile, clientId, HttpError, pseudonym, rateLimit, readJson } from './guard';
import { isService, startVisit, turnstileOn, visitId } from './visit';
import { speak } from './speech';
import { createVoiceSession } from './voice';
import { MAX_VOICE_S } from './monitor';
export { VoiceMonitor } from './monitor';
import { speechSigner, verifySpeech } from './speechsig';
import { errorFacts } from './log';
import { MAX_SUMMARY_CHARS } from './agent/compact';
import { emailConfig, handleEmail } from './email';
import { GeminiRelay } from './gemini/relay';
import { issueTicket, readTicket } from './gemini/ticket';
import { emptyProfile, type ChatEvent, type ChatRequest, type Lang } from '../shared/types';

const MAX_MESSAGE = 4000;
const MAX_HISTORY = 40;
const MAX_HISTORY_CHARS = 60_000;
const MAX_IMAGE_CHARS = 2_200_000; // ~1.6 MB JPEG as a data URL
const DAILY_CLIENT_SPEECH_CHARS = 150_000;

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function lang(v: unknown): Lang {
  return v === 'es' ? 'es' : 'en';
}

async function handleChat(request: Request, env: Env, ctx: ExecutionContext, client: string): Promise<Response> {
  await rateLimit(env.CHAT_LIMITER, client);
  await checkBudget(env, client, 'tokens', optionalLimit(env.DAILY_GLOBAL_TOKEN_BUDGET), Number(env.DAILY_CLIENT_TOKEN_BUDGET));
  const body = await readJson<ChatRequest>(request, MAX_IMAGE_CHARS + 200_000);
  const message = String(body.message ?? '').slice(0, MAX_MESSAGE);
  if (!message.trim() && !body.image) throw new HttpError(400, 'empty', 'Please type a question.');
  if (body.image && (typeof body.image !== 'string' || !body.image.startsWith('data:image/') || body.image.length > MAX_IMAGE_CHARS)) {
    throw new HttpError(413, 'image', 'That photo is too large or not an image.');
  }
  let history = (Array.isArray(body.history) ? body.history : []).filter((t) => (t?.role === 'user' || t?.role === 'assistant') && typeof t.text === 'string').slice(-MAX_HISTORY);
  while (history.reduce((n, t) => n + t.text.length, 0) > MAX_HISTORY_CHARS) history = history.slice(2);
  const req: ChatRequest = {
    message, history, image: body.image, language: lang(body.language), mode: body.mode === 'voice' ? 'voice' : 'text',
    profile: { ...emptyProfile(), ...(body.profile && typeof body.profile === 'object' ? body.profile : {}) }, today: body.today,
    summary: typeof body.summary === 'string' && body.summary.trim() ? body.summary.slice(0, MAX_SUMMARY_CHARS) : undefined,
    audience: body.audience === 'counselor' ? 'counselor' : 'self',
  };
  if (JSON.stringify(req.profile).length > 30_000) throw new HttpError(413, 'profile', 'Saved information is too large.');

  const trace = request.headers.get('x-mg-trace') === '1' && (await isService(request, env));
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  const send = (e: ChatEvent) => { writer.write(enc.encode(`data: ${JSON.stringify(e)}\n\n`)).catch(() => {}); };
  const signer = speechSigner(env, req.language, send, req.message);
  const emit = signer.emit;
  const started = Date.now();
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 150_000);
  ctx.waitUntil((async () => {
    try {
      const stats = await runCounselor(env, req, client, emit, abort.signal, trace);
      await signer.finish();
      emit({ type: 'done', usage: { input: stats.input, output: stats.output, cached: stats.cached, models: stats.models }, ms: Date.now() - started });
      console.log(JSON.stringify({ evt: 'chat', ms: Date.now() - started, rounds: stats.rounds, tools: stats.tools, in: stats.input, out: stats.output, cached: stats.cached, lang: req.language, mode: req.mode, image: !!req.image }));
      await addUsage(env, client, 'tokens', stats.input - stats.cached + stats.output * 4);
    } catch (e) {
      console.log(JSON.stringify({ evt: 'chat_error', ms: Date.now() - started, ...errorFacts(e) }));
      emit({ type: 'error', code: 'counselor', message: req.language === 'es' ? 'Lo siento, algo salió mal. Por favor, intente de nuevo.' : 'Sorry, something went wrong. Please try again.' });
    } finally {
      clearTimeout(timeout);
      await writer.close().catch(() => {});
    }
  })());
  return new Response(readable, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
}

async function handleSpeech(request: Request, env: Env, client: string): Promise<Response> {
  await rateLimit(env.SPEECH_LIMITER, client);
  await checkBudget(env, client, 'speech_chars', optionalLimit(env.DAILY_GLOBAL_SPEECH_CHARS), DAILY_CLIENT_SPEECH_CHARS);
  const body = await readJson<{ text: string; language: Lang; sig?: string }>(request, 8000);
  const text = String(body.text ?? '');
  if (!text.trim() || text.length > 1500) throw new HttpError(400, 'empty', 'Nothing to read.');
  // Only Carol's own answers can be read aloud (signed by /api/chat).
  if (!(await verifySpeech(env, text, body.sig))) throw new HttpError(403, 'unsigned', "Only Carol's answers can be read aloud.");
  await addUsage(env, client, 'speech_chars', text.length);
  return speak(env, text, lang(body.language));
}

const MAX_OPEN_VOICE = 2;   // conversations one visitor can have open at once

type VoiceBackend = 'openai' | 'gemini';

/** The voice backend for this request: VOICE_BACKEND, or the page's choice where switching is allowed (preview). */
function voiceBackend(env: Env, asked?: unknown): VoiceBackend {
  const configured: VoiceBackend = env.VOICE_BACKEND === 'gemini' && env.GEMINI_API_KEY ? 'gemini' : 'openai';
  if (env.VOICE_BACKEND_SWITCH === 'true' && (asked === 'openai' || (asked === 'gemini' && env.GEMINI_API_KEY))) return asked;
  return configured;
}

async function handleVoice(request: Request, env: Env, client: string): Promise<Response> {
  await rateLimit(env.VOICE_LIMITER, client);
  await checkBudget(env, client, 'voice_seconds', optionalLimit(env.DAILY_GLOBAL_VOICE_MINUTES, 60), Number(env.DAILY_CLIENT_VOICE_MINUTES) * 60);
  const body = await readJson<{ sdp?: string; language: Lang; audience?: string; backend?: string }>(request, 20_000);
  const backend = voiceBackend(env, body.backend);
  if (backend === 'openai' && (typeof body.sdp !== 'string' || !body.sdp.startsWith('v='))) throw new HttpError(400, 'sdp', 'Invalid voice request.');
  const open = await env.DB.prepare('SELECT COUNT(*) AS n FROM voice_sessions WHERE client = ? AND ended IS NULL AND started > ?')
    .bind(client, Date.now() - (MAX_VOICE_S + 120) * 1000).first<{ n: number }>();
  // Our own evaluations run many conversations back to back under one service identity.
  if ((open?.n ?? 0) >= MAX_OPEN_VOICE && !(await isService(request, env))) throw new HttpError(429, 'voice_busy', 'A voice conversation is already open. End it first.');
  if (backend === 'gemini') {
    // Gemini Live: the browser opens /api/voice/live with this ticket; the Worker relays (see gemini/relay.ts).
    await checkBudget(env, client, 'tokens', optionalLimit(env.DAILY_GLOBAL_TOKEN_BUDGET), Number(env.DAILY_CLIENT_TOKEN_BUDGET));
    const id = `gl_${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    await env.DB.prepare('INSERT INTO voice_sessions (id, client, started) VALUES (?, ?, ?)').bind(id, client, Date.now()).run();
    const trace = request.headers.get('x-mg-trace') === '1' && (await isService(request, env));
    const ticket = await issueTicket(env, { session: id, client, lang: lang(body.language), audience: body.audience === 'counselor' ? 'counselor' : 'self', trace });
    return json({ backend, id, ticket });
  }
  const session = await createVoiceSession(env, body.sdp!, lang(body.language), client, body.audience === 'counselor' ? 'counselor' : 'self');
  // Charge what OpenAI bills, from OpenAI's side of the session (see monitor.ts), not what the browser reports.
  await env.DB.prepare('INSERT INTO voice_sessions (id, client, started) VALUES (?, ?, ?)').bind(session.id, client, Date.now()).run();
  const monitor = env.VOICE_MONITOR.get(env.VOICE_MONITOR.idFromName(session.id));
  await monitor.fetch('https://monitor/start', { method: 'POST', body: JSON.stringify({ id: session.id, client }) });
  return json({ backend, ...session });
}

/** GET /api/voice/live?ticket=… (WebSocket): a Gemini voice conversation, relayed by the Worker. */
async function handleLive(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new HttpError(426, 'upgrade', 'Expected a WebSocket.');
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== url.host) throw new HttpError(403, 'origin', 'Cross-origin requests are not allowed.');
  checkKeyProfile(env, !/(^|[.-])preview[.-]|^localhost$|^127\.0\.0\.1$/.test(url.hostname));
  const ticket = await readTicket(env, url.searchParams.get('ticket'));
  if (!ticket || !env.GEMINI_API_KEY) throw new HttpError(403, 'ticket', 'Please start the voice conversation again.');
  const pair = new WebSocketPair();
  new GeminiRelay(env, ctx, pair[1], ticket).start();
  return new Response(null, { status: 101, webSocket: pair[0] });
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === '/api/config' && request.method === 'GET') {
        const release = await env.DB.prepare('SELECT id, created_at FROM data_release').first<{ id: string; created_at: string }>().catch(() => null);
        return json({ preview: env.KEY_PROFILE !== 'private', accessCodeRequired: env.KEY_PROFILE !== 'private' && !!env.PREVIEW_ACCESS_CODE, dataRelease: release,
          turnstile: turnstileOn(env) ? env.TURNSTILE_SITE_KEY : null, email: emailConfig(env) ? { from: emailConfig(env)!.from } : null,
          voice: { backend: voiceBackend(env), switchable: env.VOICE_BACKEND_SWITCH === 'true' && !!env.GEMINI_API_KEY } });
      }
      if (url.pathname === '/api/voice/live' && request.method === 'GET') return await handleLive(request, env, ctx, url);
      if (request.method !== 'POST') throw new HttpError(405, 'method', 'Method not allowed.');
      if (request.headers.get('origin') && new URL(request.headers.get('origin')!).host !== url.host) throw new HttpError(403, 'origin', 'Cross-origin requests are not allowed.');
      checkAccess(request, env);
      if (url.pathname === '/api/access') return json({ ok: true });
      checkKeyProfile(env, !/(^|[.-])preview[.-]|^localhost$|^127\.0\.0\.1$/.test(url.hostname));
      const ipClient = await clientId(request, env);
      if (url.pathname === '/api/visit') {
        await rateLimit(env.VOICE_LIMITER, `visit:${ipClient}`);
        return await startVisit(request, env, ipClient);
      }
      // Budgets belong to a Turnstile-verified visit when Turnstile is on, otherwise to the (hashed) IP address.
      let client = ipClient;
      if (turnstileOn(env) && url.pathname !== '/api/voice/usage') {
        const visit = await visitId(request, env);
        if (!visit) throw new HttpError(401, 'visit_required', 'Please reload the page and try again.');
        client = await pseudonym(env, `visit:${visit}`);
      }
      switch (url.pathname) {
        case '/api/chat': return await handleChat(request, env, ctx, client);
        case '/api/speech': return await handleSpeech(request, env, client);
        case '/api/voice/session': return await handleVoice(request, env, client);
        case '/api/email': return await handleEmail(request, env, client, url.origin);
        case '/api/voice/usage': {
          // Diagnostics only (budgets are charged from OpenAI's side, see monitor.ts): how the call ended and how
          // many errors GPT-Live reported. Counts only, no content.
          const r = await readJson<{ seconds?: number; errors?: number; reason?: string }>(request, 300);
          console.log(JSON.stringify({ evt: 'voice_client_report', seconds: Math.round(Number(r.seconds) || 0), errors: Math.round(Number(r.errors) || 0), reason: String(r.reason ?? '').slice(0, 20) }));
          return json({ ok: true });
        }
        default: throw new HttpError(404, 'not_found', 'Not found.');
      }
    } catch (e) {
      if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, e.status);
      console.log(JSON.stringify({ evt: 'api_error', path: url.pathname, ...errorFacts(e) }));
      return json({ error: { code: 'server', message: 'Something went wrong.' } }, 500);
    }
  },

  async scheduled(_event, env): Promise<void> {
    // Keep only two weeks of anonymous usage counters.
    const cutoff = new Date(Date.now() - 14 * 86400_000).toISOString().slice(0, 10);
    await env.DB.prepare('DELETE FROM usage_daily WHERE day < ?').bind(cutoff).run();
    await env.DB.prepare('DELETE FROM voice_sessions WHERE started < ?').bind(Date.now() - 14 * 86400_000).run();
  },
} satisfies ExportedHandler<Env>;
