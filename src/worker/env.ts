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
  DAILY_GLOBAL_TOKEN_BUDGET: string;
  DAILY_CLIENT_TOKEN_BUDGET: string;
  DAILY_GLOBAL_VOICE_MINUTES: string;
  DAILY_CLIENT_VOICE_MINUTES: string;

  /** Transcript email (see email.ts, smtp.ts). Email is offered only when EMAIL_FROM and the SMTP_PASSWORD secret are set. */
  EMAIL_FROM?: string;
  EMAIL_FROM_NAME?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  /** tls (implicit TLS, port 465; default) | starttls (port 587) | none (local testing only). */
  SMTP_SECURITY?: string;
  /** Login name; defaults to EMAIL_FROM. */
  SMTP_USER?: string;
  /** Secret. For Gmail, an app password (Google Account > Security > App passwords). */
  SMTP_PASSWORD?: string;
  DAILY_GLOBAL_EMAILS?: string;
  DAILY_CLIENT_EMAILS?: string;
}
