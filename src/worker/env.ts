export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  CHAT_LIMITER: RateLimit;
  SPEECH_LIMITER: RateLimit;
  VOICE_LIMITER: RateLimit;
  EMAIL_LIMITER: RateLimit;

  /** The only OpenAI key the Worker holds. Production: the private (no data sharing) key. */
  OPENAI_API_KEY: string;
  /** 'private' everywhere since 2026-12-01. Any other value refuses AI requests on production hosts and shows a test banner. */
  KEY_PROFILE: 'private' | 'development-unprotected';
  /** Optional for preview: when set, API calls need the x-access-code header. */
  PREVIEW_ACCESS_CODE?: string;
  /** Secret salt for hashing client IP addresses into daily-rotating identifiers. */
  HASH_SALT: string;

  COUNSEL_MODEL: string;
  /** Model that summarizes older messages in long conversations (default: COUNSEL_MODEL). */
  COMPACT_MODEL?: string;
  /** Model for the completeness check after each answer (default: COMPACT_MODEL, then COUNSEL_MODEL). */
  CHECK_MODEL?: string;
  VOICE_MODEL: string;
  VOICE_MONITOR: DurableObjectNamespace;
  /** Cloudflare Turnstile (invisible). When both are set, API calls need a visit token (see visit.ts). */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** For our own automated checks (smoke tests, evaluations), which can't pass Turnstile. */
  SERVICE_TOKEN?: string;
  LIVE_VOICE_EN?: string;
  LIVE_VOICE_ES?: string;
  SPEECH_MODEL: string;
  COUNSEL_REASONING?: string;
  /** Optional service-wide daily caps (unset = none; the providers' own spending limits cap the total). For incidents. */
  DAILY_GLOBAL_TOKEN_BUDGET?: string;
  DAILY_CLIENT_TOKEN_BUDGET: string;
  DAILY_GLOBAL_VOICE_MINUTES?: string;
  DAILY_GLOBAL_SPEECH_CHARS?: string;
  DAILY_CLIENT_VOICE_MINUTES: string;

  /** Which voice conversation to offer: "openai" (GPT-Live listens and speaks, Sol writes each answer; the default)
   *  or "gemini" (Gemini Live talks with the person itself, see gemini/relay.ts). */
  VOICE_BACKEND?: string;
  /** "true" (preview only): the browser may pick the voice backend per page (?voice=gemini or ?voice=openai). */
  VOICE_BACKEND_SWITCH?: string;
  /** Gemini API key (secret), from a billed (paid tier) Google project: free-tier data may be used to improve Google's products. */
  GEMINI_API_KEY?: string;
  GEMINI_LIVE_MODEL?: string;
  /** Preset voice names (GET /v1beta/voices?type=prebuilt). */
  GEMINI_VOICE_EN?: string;
  GEMINI_VOICE_ES?: string;
  /** Empty = fast default mode; MINIMAL | LOW | MEDIUM | HIGH adds reasoning (and latency). */
  GEMINI_THINKING?: string;
  /** "on": Carol may use Grounding with Google Search, within DAILY_*_SEARCHES. */
  GEMINI_SEARCH?: string;
  DAILY_GLOBAL_SEARCHES?: string;
  DAILY_CLIENT_SEARCHES?: string;
  /** Summarizes older parts of a Gemini voice conversation (default COMPACT_MODEL). */
  GEMINI_COMPACT_MODEL?: string;
  /** Prompt size (tokens) at which a Gemini voice conversation is compacted. */
  GEMINI_COMPACT_TOKENS?: string;

  /** Transcript email through Cloudflare Email Service (see email.ts). Offered only when EMAIL_ENABLED is "true", the
   *  binding exists and EMAIL_FROM is an address on a domain onboarded to Email Sending. */
  EMAIL?: { send(message: SendEmailMessage): Promise<{ messageId: string }> };
  EMAIL_ENABLED?: string;
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  /** Where replies go (people may reply with questions). */
  EMAIL_REPLY_TO?: string;
  DAILY_GLOBAL_EMAILS?: string;
  DAILY_CLIENT_EMAILS?: string;
}

/** The structured message the `send_email` binding accepts (Cloudflare Email Service Workers API). */
export interface SendEmailMessage {
  from: string | { email: string; name: string };
  to: string | string[];
  replyTo?: string | { email: string; name: string };
  subject: string;
  html?: string;
  text?: string;
}
