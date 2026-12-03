#!/usr/bin/env node
// Synthesize a made-up person's spoken words, for testing voice conversations (smoke tests and voice evaluations).
// Uses Gemini text-to-speech with GEMINI_API_KEY from .env. Only for synthetic test lines, never real people's words.
//
//   node scripts/synth.mjs --text "What is the Part B premium?" --out q.wav [--lang es] [--voice en-us-enzo] [--rate 16000] [--pad 20]
//
// Writes 16-bit mono WAV (or raw PCM with --raw) at --rate Hz (default 16000), with --pad seconds of silence after.
// Results are cached in evals/audio-cache/ (gitignored) by text, voice and settings.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL = 'gemini-3.8-flash-tts';
export const PERSON_VOICES = { en: 'en-us-enzo', es: 'es-419-podcaster-8' };   // older speakers, unlike Carol's voices

function key() {
  const env = existsSync(join(ROOT, '.env')) ? readFileSync(join(ROOT, '.env'), 'utf8') : '';
  const k = process.env.GEMINI_API_KEY || /^GEMINI_API_KEY=(.*)$/m.exec(env)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2');
  if (!k) throw new Error('GEMINI_API_KEY missing from .env');
  return k;
}

/** 24 kHz 16-bit PCM of `text` spoken by `voice`. */
async function tts(text, lang, voice) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],   // the text alone: a style prompt gets read aloud too
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
  });
  if (!res.ok) throw new Error(`TTS ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
  if (!part) throw new Error('TTS returned no audio');
  const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType ?? '')?.[1] ?? 24000);
  return { pcm: new Int16Array(Uint8Array.from(Buffer.from(part.inlineData.data, 'base64')).buffer), rate };
}

function resample(pcm, from, to) {
  if (from === to) return pcm;
  const out = new Int16Array(Math.floor((pcm.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const x = (i * from) / to;
    const a = Math.floor(x);
    const f = x - a;
    out[i] = Math.round((pcm[a] ?? 0) * (1 - f) + (pcm[a + 1] ?? pcm[a] ?? 0) * f);
  }
  return out;
}

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}

/** Speech for `text` as 16-bit PCM at `rate`, followed by `pad` seconds of silence (cached). */
export async function synth(text, { lang = 'en', voice = PERSON_VOICES[lang] ?? PERSON_VOICES.en, rate = 16000, pad = 0 } = {}) {
  const dir = join(ROOT, 'evals', 'audio-cache');
  const id = createHash('sha256').update(JSON.stringify([MODEL, 2, text, voice, lang])).digest('hex').slice(0, 20);
  const file = join(dir, `${id}.pcm24`);
  let pcm24;
  if (existsSync(file)) pcm24 = new Int16Array(Uint8Array.from(readFileSync(file)).buffer);
  else {
    const t = await tts(text, lang, voice);
    pcm24 = resample(t.pcm, t.rate, 24000);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, Buffer.from(pcm24.buffer));
  }
  const speech = resample(pcm24, 24000, rate);
  const out = new Int16Array(speech.length + Math.round(pad * rate));
  out.set(speech);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const a = process.argv.slice(2);
  const arg = (n, d) => (a.includes(`--${n}`) ? a[a.indexOf(`--${n}`) + 1] : d);
  const text = arg('text');
  const out = arg('out');
  if (!text || !out) { console.error('usage: synth.mjs --text "…" --out file.wav [--lang en|es] [--voice id] [--rate 16000] [--pad 0] [--raw]'); process.exit(2); }
  const rate = Number(arg('rate', 16000));
  const pcm = await synth(text, { lang: arg('lang', 'en'), voice: arg('voice', undefined), rate, pad: Number(arg('pad', 0)) });
  writeFileSync(out, a.includes('--raw') ? Buffer.from(pcm.buffer) : wav(pcm, rate));
  console.log(JSON.stringify({ out, seconds: Math.round((pcm.length / rate) * 10) / 10 }));
}
