// Read-aloud only speaks what Carol wrote. /api/chat signs each spoken unit of its answer (and of its cards) with
// an HMAC; /api/speech refuses text without a valid signature. Without this, anyone could use the open-source
// client's endpoint as a free text-to-speech service at our expense.

import { cardUnits, speechUnits } from '../shared/slides';
import type { ChatEvent, Lang, SourceRef } from '../shared/types';
import type { Env } from './env';
import { today } from './guard';

const keys = new Map<string, Promise<CryptoKey>>();
function key(env: Env): Promise<CryptoKey> {
  const secret = `${env.HASH_SALT ?? 'dev-salt'}|speech`;
  let k = keys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    keys.set(secret, k);
  }
  return k;
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** "day.signature", valid on the day it was made and the next (answers can be replayed later the same visit). */
export async function signSpeech(env: Env, text: string, day = today()): Promise<string> {
  return `${day}.${hex(await crypto.subtle.sign('HMAC', await key(env), new TextEncoder().encode(`${day}|${text}`)))}`;
}

export async function verifySpeech(env: Env, text: string, sig: unknown): Promise<boolean> {
  if (typeof sig !== 'string') return false;
  const [day, mac] = sig.split('.');
  if (!day || !mac || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const age = (Date.parse(today()) - Date.parse(day)) / 86_400_000;
  if (!(age >= 0 && age <= 1)) return false;
  return (await signSpeech(env, text, day)) === sig;   // both are fixed-length hex of an HMAC
}

/**
 * Each exchange (the question as sent, Carol's whole answer, and the sources she cited), signed the same way, so
 * /api/email sends only real exchanges: never text or links someone made up and mailed from our address.
 * Valid for a week: people may email a conversation later.
 */
export async function signAnswer(env: Env, question: string, text: string, sources: SourceRef[] | undefined, day = today()): Promise<string> {
  return signSpeech(env, `answer|${JSON.stringify([question, text, sources ?? []])}`, day);
}

export async function verifyAnswer(env: Env, question: string, text: string, sources: SourceRef[] | undefined, sig: unknown): Promise<boolean> {
  if (typeof sig !== 'string') return false;
  const day = sig.split('.')[0] ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const age = (Date.parse(today()) - Date.parse(day)) / 86_400_000;
  if (!(age >= 0 && age <= 7)) return false;
  return (await signAnswer(env, question, text, sources, day)) === sig;
}

/** Wraps the chat stream: after text arrives, sign each newly completed spoken unit; at the end, all of them. */
export function speechSigner(env: Env, lang: Lang, emit: (e: ChatEvent) => void, question = '') {
  let answer = '';
  let sources: SourceRef[] | undefined;
  const signed = new Set<string>();
  let chain = Promise.resolve();
  const signNew = (units: string[]) => {
    const fresh = units.filter((u) => !signed.has(u));
    if (!fresh.length) return;
    for (const u of fresh) signed.add(u);
    chain = chain.then(async () => {
      emit({ type: 'speech', items: await Promise.all(fresh.map(async (text) => ({ text, sig: await signSpeech(env, text) }))) });
    }).catch(() => {});
  };
  return {
    emit(e: ChatEvent): void {
      emit(e);
      if (e.type === 'text') { answer += e.delta; signNew(speechUnits(answer, lang, false)); }
      else if (e.type === 'reset') answer = '';
      else if (e.type === 'revise') answer = e.text;
      else if (e.type === 'sources') sources = e.sources;
    },
    async finish(): Promise<void> {
      signNew([...speechUnits(answer, lang, true), ...cardUnits(answer, lang)]);
      await chain;
      if (answer.trim()) emit({ type: 'signed', sig: await signAnswer(env, question, answer, sources) });
    },
  };
}
