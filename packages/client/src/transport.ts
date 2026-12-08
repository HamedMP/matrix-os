/**
 * How the SDK reaches a Matrix server (spec 2773 S2). `httpTransport` serves
 * first-party renderers today; the token (A3) and bridge transports implement
 * the same interface.
 */
export interface CallOptions {
  signal?: AbortSignal;
  /** Default 10 s, capped at 60 s (spec 2773 S3). */
  timeoutMs?: number;
}

export interface ClientTransport {
  /** Calls one operation and returns its raw `result`. Throws `MatrixClientError` only. */
  call(operation: string, input: unknown, options?: CallOptions): Promise<unknown>;
}

export const DEFAULT_CALL_TIMEOUT_MS = 10_000;
export const MAX_CALL_TIMEOUT_MS = 60_000;

export function callTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return DEFAULT_CALL_TIMEOUT_MS;
  return Math.min(Math.floor(timeoutMs), MAX_CALL_TIMEOUT_MS);
}
