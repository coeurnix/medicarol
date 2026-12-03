// Types shared by the browser app and the Worker.

export type Lang = 'en' | 'es';

/** Who MediCarol is helping: the person themselves, or a counselor helping someone else (a client). */
export type Audience = 'self' | 'counselor';

export interface Medication {
  name: string;            // as the person said it, e.g. "Eliquis 5 mg"
  rxcui?: string;          // RxNorm product id once matched
  matched?: string;        // RxNorm name, e.g. "apixaban 5 MG Oral Tablet [Eliquis]"
  quantity?: number;       // units per fill
  daysSupply?: number;     // 30 | 60 | 90
  frequency?: string;      // "twice a day"
}

export interface Pharmacy { name: string; npi?: string; zip?: string; address?: string }
export interface Provider { name: string; npi?: string; specialty?: string; important?: boolean; note?: string }

/** The person's compact profile. Facts only — never the conversation. Stored encrypted in the browser. */
export interface Profile {
  v: 1;
  updatedAt?: string;
  name?: string;                     // what they like to be called (first name or nickname), only if offered
  zip?: string;
  county?: string;
  countyFips?: string;
  age?: number;
  birthMonth?: string;               // YYYY-MM (only if offered; useful for enrollment periods)
  medicareStatus?: string;           // short description, e.g. "Has Part A and Part B since 2019"
  partAStart?: string;               // YYYY-MM
  partBStart?: string;               // YYYY-MM
  currentCoverage?: string;          // e.g. "PacificSource Medicare Essentials (HMO) H3864-001"
  currentPlanKey?: string;           // e.g. "H3864-001-0"
  otherCoverage: string[];           // employer, retiree, VA, TRICARE, OHP/Medicaid, ...
  helpPrograms: string[];            // Extra Help, QMB, OHP Plus, ...
  medications: Medication[];
  pharmacies: Pharmacy[];
  providers: Provider[];
  conditions: string[];              // only what the person chose to share
  upcomingCare: string[];            // planned procedures, treatments
  priorities: string[];              // "keep Dr. Lee", "low monthly cost", "dental"
  income?: { monthly?: number; householdSize?: number; resources?: number; note?: string };
  travel?: string;
  notes: string[];
}

export const emptyProfile = (): Profile => ({
  v: 1, otherCoverage: [], helpPrograms: [], medications: [], pharmacies: [], providers: [],
  conditions: [], upcomingCare: [], priorities: [], notes: [],
});

/** A change Carol proposes to the profile. The browser applies it and shows it so the person can undo it. */
export interface ProfileUpdate {
  field: ProfileField;
  op: 'set' | 'add' | 'remove';
  value: string;
  details?: Record<string, string | number | boolean | null>;
}
export const PROFILE_FIELDS = [
  'name', 'zip', 'county', 'age', 'birthMonth', 'medicareStatus', 'partAStart', 'partBStart', 'currentCoverage', 'currentPlanKey',
  'otherCoverage', 'helpPrograms', 'medications', 'pharmacies', 'providers', 'conditions', 'upcomingCare', 'priorities',
  'income', 'travel', 'notes',
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export interface ChatTurn { role: 'user' | 'assistant'; text: string }

export interface ChatRequest {
  message: string;
  history: ChatTurn[];
  profile: Profile;
  language: Lang;
  mode: 'text' | 'voice';
  image?: string;          // data URL (JPEG), already downscaled in the browser
  today?: string;          // YYYY-MM-DD in the person's timezone
  summary?: string;        // summary of earlier messages no longer sent word for word (see worker/agent/compact.ts)
  audience?: Audience;     // default 'self'
}

/** A tap-to-answer reply. Input kinds open a small field; `message` may contain {value}. */
export const REPLY_KINDS = ['send', 'text', 'zip', 'number', 'money', 'list', 'multi', 'email'] as const;
export type ReplyKind = (typeof REPLY_KINDS)[number];
export interface QuickReply { label: string; kind: ReplyKind; message?: string; prompt?: string; options?: string[] }

export interface SourceRef {
  id: string;              // S1, S2 ... (per answer)
  title: string;
  publisher: string;
  url: string;
  date?: string;           // published or retrieved date
  year?: number;           // plan year when applicable
}

/** Server-sent events from /api/chat */
export type ChatEvent =
  | { type: 'status'; text: string }
  | { type: 'text'; delta: string }
  | { type: 'reset' }
  | { type: 'profile'; updates: ProfileUpdate[] }
  | { type: 'sources'; sources: SourceRef[] }
  | { type: 'suggestions'; items: QuickReply[] }
  | { type: 'speech'; items: { text: string; sig: string }[] }   // signed read-aloud units (see worker/speechsig.ts)
  | { type: 'answered' }   // the spoken answer is final; only detail may still be added (voice reads on)
  | { type: 'revise'; text: string; added: string[] }   // the whole answer again, with must-cover detail added (worker/agent/check.ts)
  | { type: 'summary'; text: string; covered: number }   // fold the first `covered` history messages into this summary
  | { type: 'trace'; tool: string; args: string; result: string }   // tool calls and results, only for our own evaluations (x-mg-trace with SERVICE_TOKEN)
  | { type: 'signed'; sig: string }   // signature over the question, the final answer and its sources, so it can be emailed (see worker/speechsig.ts)
  | { type: 'done'; usage?: { input: number; output: number; cached: number; models?: Record<string, { input: number; cached: number; write: number; output: number }> }; ms: number }
  | { type: 'error'; code: string; message: string };
