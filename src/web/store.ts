// Browser storage for MediCarol.
// - Profile: encrypted (AES-GCM) in IndexedDB with a non-extractable key that never leaves this browser.
//   "Forget everything" deletes the key and the data. In shared-computer mode the profile lives only in memory.
// - Conversation: sessionStorage (cleared when the tab closes).
// - Settings (text size, language, sound, shared mode, preview access code): localStorage. No personal data.

import { emptyProfile, type Audience, type Lang, type Profile, type ProfileUpdate, type SourceRef } from '../shared/types';

const DB_NAME = 'medicareguide';
const STORE = 'kv';

// One shared connection per tab. It closes itself when another tab deletes the database ("versionchange"),
// so "Forget everything" in one tab is never blocked by another.
let dbPromise: Promise<IDBDatabase> | null = null;
// Set after this device's information was erased (here or in another tab): nothing may be written back.
let erased = false;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

async function closeDb(): Promise<void> {
  const p = dbPromise;
  dbPromise = null;
  if (p) { try { (await p).close(); } catch { /* never opened */ } }
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result as T | undefined);
    r.onerror = () => reject(r.error);
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  if (erased) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deviceKey(): Promise<CryptoKey> {
  let key = await idbGet<CryptoKey>('key');
  if (!key) {
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await idbSet('key', key);
  }
  return key;
}

export interface Settings { size: number; lang: Lang; sound: boolean; shared: boolean; access?: string; soundSet?: boolean; audience?: Audience }

/**
 * Keep the profile in memory only (never on the device): on a shared computer, and in counselor mode, where the facts
 * belong to a client and must not carry over to the next one.
 */
export const memoryOnly = (s: Pick<Settings, 'shared' | 'audience'>): boolean => s.shared || s.audience === 'counselor';

export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem('mg.settings') ?? '{}') as Partial<Settings>;
    const navLang: Lang = navigator.language?.toLowerCase().startsWith('es') ? 'es' : 'en';
    return { size: s.size ?? 2, lang: s.lang ?? navLang, sound: s.sound ?? true, shared: s.shared ?? false, access: s.access, soundSet: s.soundSet, audience: s.audience === 'counselor' || s.audience === 'self' ? s.audience : undefined };
  } catch {
    return { size: 2, lang: 'en', sound: true, shared: false };
  }
}

export function saveSettings(s: Settings): void {
  localStorage.setItem('mg.settings', JSON.stringify(s));
}

let memoryProfile: Profile | null = null;

export async function loadProfile(shared: boolean): Promise<Profile> {
  if (shared) return memoryProfile ?? emptyProfile();
  try {
    const rec = await idbGet<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>('profile');
    if (!rec) return emptyProfile();
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, await deviceKey(), rec.data);
    return { ...emptyProfile(), ...(JSON.parse(new TextDecoder().decode(plain)) as Profile) };
  } catch {
    return emptyProfile();
  }
}

export async function saveProfile(p: Profile, shared: boolean): Promise<void> {
  const profile = { ...p, updatedAt: new Date().toISOString() };
  if (shared) { memoryProfile = profile; return; }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deviceKey(), new TextEncoder().encode(JSON.stringify(profile)));
  await idbSet('profile', { iv, data });
}

// Tells other open MediCarol tabs that this device's information was erased.
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('medicarol') : null;

/** Another tab erased everything: drop what this tab holds and let the app reload. */
export function onErasedElsewhere(cb: () => void): () => void {
  if (!channel) return () => {};
  const handler = (e: MessageEvent) => {
    if (e.data !== 'erased') return;
    erased = true;
    memoryProfile = null;
    sessionStorage.clear();
    void closeDb();
    cb();
  };
  channel.addEventListener('message', handler);
  return () => channel.removeEventListener('message', handler);
}

/**
 * Erase everything this app stored on the device. Resolves only once the saved profile and its key are gone;
 * rejects if they could not be erased. Other tabs are told to drop what they hold, so they can't write it back.
 */
export async function forgetEverything(): Promise<void> {
  erased = true;
  memoryProfile = null;
  sessionStorage.clear();
  const s = loadSettings();
  saveSettings({ size: s.size, lang: s.lang, sound: s.sound, shared: s.shared, access: s.access, audience: s.audience });
  channel?.postMessage('erased');
  try {
    // 1. Erase the records and confirm they are gone. This works even while another tab has the database open.
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('aborted'));
    });
    const left = await new Promise<number>((resolve, reject) => {
      const r = db.transaction(STORE, 'readonly').objectStore(STORE).count();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    if (left !== 0) throw new Error('records remain');
    // 2. Delete the (now empty) database. Other tabs close their connection when asked; if one is slow, the
    //    deletion finishes when it closes. The information itself is already gone.
    await closeDb();
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      const slow = setTimeout(resolve, 4000);
      req.onsuccess = () => { clearTimeout(slow); resolve(); };
      req.onerror = () => { clearTimeout(slow); reject(req.error); };
    });
  } finally {
    // Allow saving again for whoever uses the device next (after the app resets).
    setTimeout(() => { erased = false; }, 0);
  }
}

// ---------------------------------------------------------------- conversation (this tab only)

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** Something Carol said in a voice conversation on her own (greeting, short replies), not a written answer. */
  live?: boolean;
  /** Signed read-aloud units of this answer (see worker/speechsig.ts). */
  speech?: { text: string; sig: string }[];
  sources?: SourceRef[];
  noted?: { label: string; undo: ProfileUpdate[]; undone?: boolean }[];
  error?: boolean;
  imageNote?: boolean;
  at?: string;             // ISO time, for the transcript
  sig?: string;            // signature over the question, the final answer and its sources (lets /api/email send it)
  q?: string;              // the question exactly as sent with it (signed together)
}

export function loadConversation(): StoredMessage[] {
  try { return JSON.parse(sessionStorage.getItem('mg.conversation') ?? '[]') as StoredMessage[]; } catch { return []; }
}

export function saveConversation(msgs: StoredMessage[], shared: boolean): void {
  if (shared) return;
  try { sessionStorage.setItem('mg.conversation', JSON.stringify(msgs.slice(-60))); } catch { /* storage full: ignore */ }
}

export function clearConversation(): void {
  sessionStorage.removeItem('mg.conversation');
  sessionStorage.removeItem('mg.summary');
}

/** Summary of the earliest messages, which are then no longer sent word for word. `through` = last message covered. */
export interface ConversationSummary { text: string; through: string }

export function loadSummary(): ConversationSummary | null {
  try { return JSON.parse(sessionStorage.getItem('mg.summary') ?? 'null') as ConversationSummary | null; } catch { return null; }
}

export function saveSummary(s: ConversationSummary, shared: boolean): void {
  if (shared) return;   // shared-device mode keeps nothing in storage; the summary lives in memory only
  try { sessionStorage.setItem('mg.summary', JSON.stringify(s)); } catch { /* storage full: ignore */ }
}

// ---------------------------------------------------------------- export / import

const FORMAT = 'medicareguide-profile';

async function passKey(pass: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310_000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function exportProfile(p: Profile, passphrase?: string): Promise<Blob> {
  const base = { format: FORMAT, version: 1, exported: new Date().toISOString().slice(0, 10) };
  if (!passphrase) return new Blob([JSON.stringify({ ...base, profile: p }, null, 2)], { type: 'application/json' });
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await passKey(passphrase, salt), new TextEncoder().encode(JSON.stringify(p))));
  return new Blob([JSON.stringify({ ...base, encrypted: { salt: b64(salt), iv: b64(iv), data: b64(data) } }, null, 2)], { type: 'application/json' });
}

export async function importProfile(file: File, passphrase?: string): Promise<Profile> {
  const doc = JSON.parse(await file.text()) as { format?: string; profile?: Profile; encrypted?: { salt: string; iv: string; data: string } };
  if (doc.format !== FORMAT) throw new Error('not a MediCarol file');
  if (doc.profile) return { ...emptyProfile(), ...doc.profile };
  if (!doc.encrypted || !passphrase) throw new Error('password required');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(doc.encrypted.iv) }, await passKey(passphrase, unb64(doc.encrypted.salt)), unb64(doc.encrypted.data));
  return { ...emptyProfile(), ...(JSON.parse(new TextDecoder().decode(plain)) as Profile) };
}
