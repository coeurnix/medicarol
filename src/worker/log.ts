// Log-safe error facts. Error messages and provider response bodies can echo what the person wrote (a provider's
// "invalid value" message may quote the input), so logs get only the kind of error and, for provider errors, the
// HTTP status and the provider's error code. Never message text or bodies.

/** An error response from an AI provider. `code` is the provider's machine-readable code, never its message. */
export class UpstreamError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`Upstream ${status} ${code}`);
    this.name = 'UpstreamError';
  }
}

/** Pull only the machine-readable error code out of a provider error body (JSON) or error object. */
export function upstreamCode(body: unknown): string {
  let v: unknown = body;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return 'unparsed'; } }
  const err = (v as { error?: { code?: unknown; type?: unknown } })?.error ?? (v as { code?: unknown; type?: unknown });
  const code = err?.code ?? err?.type;
  return typeof code === 'string' ? code.replace(/[^\w.-]/g, '').slice(0, 60) || 'unknown' : 'unknown';
}

export function errorFacts(e: unknown): Record<string, string | number> {
  if (e instanceof UpstreamError) return { kind: 'upstream', status: e.status, code: e.code };
  if (e instanceof Error) return { kind: e.name };
  return { kind: typeof e };
}
