// Read-aloud for typed conversations: gpt-realtime-2.1-mini used as a verbatim speech synthesizer.
// The Worker opens a Realtime WebSocket, asks for an out-of-band audio response, and streams the audio
// back to the browser in simple frames: [1 byte type][4 bytes big-endian length][payload].
//   type 1 = PCM16 mono 24 kHz audio, type 2 = transcript of what was spoken (UTF-8, at the end), type 3 = error.

import type { Env } from './env';
import type { Lang } from '../shared/types';

const INSTRUCTIONS: Record<Lang, string> = {
  en: 'You are the voice of Carol, a friendly, calm Medicare guide. You are a text-to-speech engine: read the user text aloud exactly as written, word for word, in the language it is written in. Do not add, skip, or change any words. Read dollar amounts, percentages and dates exactly. Speak warmly, clearly and at an unhurried pace, like a patient counselor talking with an older adult.',
  es: 'Usted es la voz de Carol, una guía de Medicare amable y tranquila. Es un motor de texto a voz: lea en voz alta el texto del usuario exactamente como está escrito, palabra por palabra, en el idioma en que está escrito. No agregue, omita ni cambie palabras. Lea exactamente las cantidades de dinero, porcentajes y fechas. Hable con calidez, claridad y sin prisa, como una consejera paciente que habla con una persona mayor.',
};

function frame(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, payload.length);
  out.set(payload, 5);
  return out;
}

export async function speak(env: Env, text: string, lang: Lang, voice = 'marin'): Promise<Response> {
  const upstream = await fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent(env.SPEECH_MODEL)}`, {
    headers: { Upgrade: 'websocket', Authorization: `Bearer ${env.OPENAI_API_KEY}` },
  });
  const ws = upstream.webSocket;
  if (!ws) return new Response(`speech upstream ${upstream.status}`, { status: 502 });
  ws.accept();
  const enc = new TextEncoder();
  let transcript = '';
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const finish = () => { try { controller.close(); } catch { /* already closed */ } try { ws.close(1000); } catch { /* ignore */ } };
      const timer = setTimeout(() => { controller.enqueue(frame(3, enc.encode('timeout'))); finish(); }, 60_000);
      ws.addEventListener('message', (m) => {
        let ev: { type: string; delta?: string; error?: { message?: string } };
        try { ev = JSON.parse(typeof m.data === 'string' ? m.data : new TextDecoder().decode(m.data as ArrayBuffer)); } catch { return; }
        if (ev.type === 'response.output_audio.delta' && ev.delta) {
          const bin = Uint8Array.from(atob(ev.delta), (c) => c.charCodeAt(0));
          controller.enqueue(frame(1, bin));
        } else if (ev.type === 'response.output_audio_transcript.delta' && ev.delta) {
          transcript += ev.delta;
        } else if (ev.type === 'response.done') {
          clearTimeout(timer);
          controller.enqueue(frame(2, enc.encode(transcript)));
          finish();
        } else if (ev.type === 'error') {
          clearTimeout(timer);
          controller.enqueue(frame(3, enc.encode(ev.error?.message?.slice(0, 200) ?? 'error')));
          finish();
        }
      });
      ws.addEventListener('close', () => { clearTimeout(timer); finish(); });
      ws.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', output_modalities: ['audio'], instructions: INSTRUCTIONS[lang],
        audio: { output: { voice, format: { type: 'audio/pcm', rate: 24000 } } } } }));
      ws.send(JSON.stringify({ type: 'response.create', response: { conversation: 'none', output_modalities: ['audio'],
        input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }] } }));
    },
    cancel() { try { ws.close(1000); } catch { /* ignore */ } },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
}
