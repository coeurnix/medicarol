#!/usr/bin/env node
// Browser smoke tests against a deployment, using an installed Chrome or Edge (headless, via the DevTools protocol;
// no extra dependencies). Run after every deploy:
//
//   npm run smoke                       # https://medicareguide-preview.coeurnix.workers.dev
//   npm run smoke -- --base http://localhost:5173 --no-voice
//   npm run smoke -- --gemini                 # also Gemini voice (preview: ?voice=gemini), with a spoken question
//   npm run smoke -- --gemini --only Gemini   # just that test
//
// Checks: welcome flow; a typed question gets an answer, read-aloud works (signed speech), and the answer is signed for
// email; counselor mode (chosen on the welcome page) answers about a client and keeps nothing on the device; Spanish at the largest
// text size fits a 320 px screen; "Start over" returns to the welcome page; a voice conversation connects, Carol's
// greeting appears as she speaks, and End works (uses a fake microphone; costs about a minute of GPT-Live).
// Turnstile can't be passed by automation (that's its job), so requests carry SERVICE_TOKEN from .env.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const base = (args.includes('--base') ? args[args.indexOf('--base') + 1] : 'https://medicareguide-preview.coeurnix.workers.dev').replace(/\/$/, '');
const voice = !args.includes('--no-voice');
const env = Object.fromEntries((existsSync('.env') ? readFileSync('.env', 'utf8') : '').split(/\r?\n/).map((l) => /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^(['"])(.*)\1$/, '$2')]));

const BROWSERS = [
  process.env.SMOKE_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
].filter(Boolean);
const browserPath = BROWSERS.find((p) => existsSync(p));
if (!browserPath) { console.error('No Chrome or Edge found; set SMOKE_BROWSER.'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage({ width = 390, height = 844, audioFile = '' } = {}) {
  const port = 9400 + Math.floor(Math.random() * 500);
  const proc = spawn(browserPath, ['--headless=new', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    ...(audioFile ? [`--use-file-for-fake-audio-capture=${audioFile}%noloop`] : []),
    `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmpdir(), `mg-smoke-${port}-${Date.now()}`)}`, '--no-first-run', '--mute-audio',
    '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let targets = [];
  for (let i = 0; i < 80 && !targets.length; i++) { try { targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === 'page'); } catch { /* starting */ } await sleep(250); }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description?.split('\n')[0] ?? 'exception');
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error' && /Content Security Policy/.test(d.params.entry.text)) errors.push(d.params.entry.text.slice(0, 160));
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable']) await send(m);
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  if (env.SERVICE_TOKEN) await send('Network.setExtraHTTPHeaders', { headers: { 'x-mg-service': env.SERVICE_TOKEN } });
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
  const page = {
    errors,
    async go(path = '/') { await send('Page.navigate', { url: base + path }); await sleep(2500); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluation failed');
      return r.result?.result?.value;
    },
    /** Wait until expr is truthy (polls), or fail after ms. */
    async until(expr, ms, what) {
      const end = Date.now() + ms;
      for (;;) { const v = await page.eval(expr).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(400); }
    },
    click: (text) => page.eval(`(() => { const b = [...document.querySelectorAll('button')].reverse().find((b) => b.offsetParent !== null && b.textContent.trim().includes(${JSON.stringify(text)})); if (!b) throw new Error('no button: ' + ${JSON.stringify(text)}); b.click(); return true; })()`),
    close() { ws.close(); proc.kill(); },
  };
  return page;
}

// Pretend this tab already passed Turnstile (the service header authorizes requests instead).
const SKIP_CHECK = `sessionStorage.setItem('mg.visit', JSON.stringify({ token: 'smoke', expires: Date.now() + 3600000 }))`;
const TYPE = (q) => `(() => { const ta = document.querySelector('#composer-input'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(q)}); ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;

const results = [];
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : '';   // run just the tests whose name contains this
async function test(name, fn, opts) {
  if (only && !name.includes(only)) return;
  const page = await openPage(opts);
  const t0 = Date.now();
  try {
    await fn(page);
    if (page.errors.length) throw new Error(`page errors: ${page.errors.slice(0, 3).join(' | ')}`);
    results.push({ name, ok: true, s: Math.round((Date.now() - t0) / 1000) });
    console.log(`PASS  ${name} (${Math.round((Date.now() - t0) / 1000)} s)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`FAIL  ${name}: ${e.message}`);
  } finally {
    page.close();
  }
}

await test('welcome → type → answer → read aloud', async (p) => {
  await p.go();
  await p.eval(`localStorage.clear(); sessionStorage.clear(); ${SKIP_CHECK}; true`);
  await p.go();
  await p.click('Get started'); await sleep(300);
  await p.click('Myself'); await sleep(300);
  await p.click('Next'); await sleep(300);
  await p.click('Type'); await sleep(800);
  await p.eval(TYPE('What does Medicare Part B cover?')); await sleep(300);
  await p.eval(`document.querySelector('button.icon-btn.send').click(), true`);
  await p.until(`(() => { const m = JSON.parse(sessionStorage.getItem('mg.conversation') || '[]').find((m) => m.role === 'assistant'); return m && m.text.length > 100 && (m.speech || []).length > 0 && !document.querySelector('.status .dots'); })()`, 90_000, 'answer with signed speech');
  if (await p.eval(`!!document.querySelector('.error-note')`)) throw new Error('answer shows an error');
  await p.until(`(() => { const m = JSON.parse(sessionStorage.getItem('mg.conversation') || '[]').find((m) => m.role === 'assistant'); return m && m.sig && typeof m.q === 'string'; })()`, 10_000, 'answer signed for email');
  await p.click('Read aloud');
  await p.until(`!!document.querySelector('.step.speaking')`, 20_000, 'read-aloud starts');
  if (await p.eval(`/couldn|no se pudo/i.test(document.querySelector('.notice')?.textContent || '')`)) throw new Error('read-aloud failed');
});

await test('Spanish, largest text, 320 px: nothing wider than the screen', async (p) => {
  await p.go();
  await p.eval(`localStorage.setItem('mg.settings', JSON.stringify({ size: 5, lang: 'es', sound: false, soundSet: true, shared: false })); sessionStorage.clear(); ${SKIP_CHECK}; true`);
  await p.go();
  for (let i = 0; i < 5; i++) {
    const w = await p.eval('document.documentElement.scrollWidth');
    if (w > 320) throw new Error(`welcome page ${i + 1} is ${w} px wide`);
    const next = await p.eval(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.offsetParent && /Comenzar|Siguiente|Para mí/.test(b.textContent)); return b ? b.textContent.match(/Comenzar|Siguiente|Para mí/)[0] : ''; })()`);
    if (!next) break;
    await p.click(next); await sleep(300);
  }
}, { width: 320, height: 640 });

await test('counselor mode: chosen at the start, answers about the client, nothing kept on the device', async (p) => {
  await p.go();
  await p.eval(`localStorage.clear(); sessionStorage.clear(); ${SKIP_CHECK}; true`);
  await p.go();
  await p.click('Get started'); await sleep(300);
  await p.click('A client I counsel'); await sleep(300);
  await p.click('Next'); await sleep(300);
  await p.click('Type'); await sleep(800);
  await p.eval(TYPE('My client in Eugene turns 65 in March. When can she sign up for Part B?')); await sleep(300);
  await p.eval(`document.querySelector('button.icon-btn.send').click(), true`);
  const text = await p.until(`(() => { const m = JSON.parse(sessionStorage.getItem('mg.conversation') || '[]').find((m) => m.role === 'assistant'); return m && m.text.length > 100 && !document.querySelector('.status .dots') && m.text; })()`, 90_000, 'answer');
  if (!/\b(she|her|your client|the client)\b/i.test(text)) throw new Error('answer does not speak about the client');
  if (await p.eval(`JSON.parse(localStorage.getItem('mg.settings') || '{}').audience !== 'counselor'`)) throw new Error('audience not saved');
  const stored = await p.eval(`new Promise((resolve) => { const r = indexedDB.open('medicareguide'); r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('kv')) { db.close(); resolve(0); return; } const c = db.transaction('kv').objectStore('kv').count(); c.onsuccess = () => { db.close(); resolve(c.result); }; }; r.onerror = () => resolve(0); })`);
  if (stored) throw new Error('client information saved on the device');
  await p.click('Menu'); await sleep(400);
  if (!(await p.eval(`/Client information/.test(document.body.textContent)`))) throw new Error('menu not in counselor mode');
});

await test('Start over returns to the welcome page', async (p) => {
  await p.go();
  await p.eval(`localStorage.clear(); sessionStorage.setItem('mg.started', '1'); ${SKIP_CHECK}; true`);
  await p.go();
  await p.click('Menu'); await sleep(400);
  await p.click('Start over for someone else'); await sleep(400);
  await p.click('Forget everything');
  await p.until(`!!document.querySelector('.welcome')`, 5000, 'welcome page');
});

if (voice) {
  await test('voice: connect, greeting appears as Carol speaks, End', async (p) => {
    await p.go();
    await p.eval(`localStorage.setItem('mg.settings', JSON.stringify({ size: 2, lang: 'en', sound: true, soundSet: true, shared: false })); sessionStorage.setItem('mg.started', '1'); ${SKIP_CHECK}; true`);
    await p.go();
    await p.click('Talk with Carol');
    await p.until(`!!document.querySelector('.voice-bar')`, 5000, 'voice bar');
    await p.until(`!document.querySelector('#composer-input')`, 2000, 'typing box hidden');
    await p.until(`(document.querySelector('.bubble.live')?.textContent || '').split(' ').length > 5`, 25_000, 'greeting appears');
    const first = await p.eval(`document.querySelector('.bubble.live').textContent.length`);
    await sleep(2500);
    const later = await p.eval(`document.querySelector('.bubble.live').textContent.length`);
    if (!(later > first)) throw new Error('greeting did not grow word by word');
    await p.click('End');
    await p.until(`!document.querySelector('.voice-bar') && !!document.querySelector('#composer-input')`, 5000, 'voice ends');
  });
}

// Gemini voice (preview, ?voice=gemini): a synthetic person asks a question out loud after Carol's greeting; the answer
// arrives as she speaks, then gets its sources and signature. Costs a few cents of Gemini Live.
if (voice && args.includes('--gemini')) {
  const { synth } = await import('./synth.mjs');
  const wavFile = join(tmpdir(), `mg-smoke-question-${Date.now()}.wav`);
  const speech = await synth('What is the Part B premium for 2027?', { rate: 16000 });
  const pcm = new Int16Array(Math.round(16000 * 16) + speech.length + 16000 * 30);   // 16 s quiet (greeting), question, quiet
  pcm.set(speech, 16000 * 16);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.byteLength, 40);
  writeFileSync(wavFile, Buffer.concat([h, Buffer.from(pcm.buffer)]));
  await test('voice (Gemini): greeting, spoken question, answer with sources and signature, End', async (p) => {
    await p.go('/?voice=gemini');
    await p.eval(`localStorage.setItem('mg.settings', JSON.stringify({ size: 2, lang: 'en', sound: true, soundSet: true, shared: false })); sessionStorage.setItem('mg.started', '1'); ${SKIP_CHECK}; true`);
    await p.go('/?voice=gemini');
    await p.click('Talk with Carol');
    await p.until(`!!document.querySelector('.voice-bar')`, 5000, 'voice bar');
    await p.until(`(document.querySelector('.bubble.live')?.textContent || '').split(' ').length > 5`, 25_000, 'greeting appears');
    await p.until(`[...document.querySelectorAll('.msg.user')].some((m) => /part b/i.test(m.textContent))`, 40_000, 'spoken question recognized');
    const answer = await p.until(`(() => { const m = JSON.parse(sessionStorage.getItem('mg.conversation') || '[]').filter((m) => m.role === 'assistant' && m.sig).pop(); return m && m.text; })()`, 60_000, 'signed answer');
    if (!/209|two hundred nine/i.test(answer)) throw new Error(`answer lacks the 2027 premium: ${answer.slice(0, 160)}`);
    if (!(await p.eval(`JSON.parse(sessionStorage.getItem('mg.conversation') || '[]').some((m) => (m.sources || []).length)`))) throw new Error('answer has no sources');
    await p.click('End');
    await p.until(`!document.querySelector('.voice-bar') && !!document.querySelector('#composer-input')`, 5000, 'voice ends');
  }, { audioFile: wavFile });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
