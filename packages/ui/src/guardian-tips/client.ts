/**
 * Guardian setup tips client (spec 2711). The gateway routes live in
 * `packages/gateway/src/guardian/routes.ts`. Surfaces inject a transport bound
 * to their gateway client; it throws an error carrying `status` or
 * `httpStatus` for a non-2xx answer.
 */

export const GUARDIAN_STATE_PATH = "/api/guardian/state";
export const GUARDIAN_MUTE_PATH = "/api/guardian/mute";

export interface GuardianTipsTransport {
  get<T>(path: string, signal: AbortSignal): Promise<T>;
  post<T>(path: string, body: unknown, signal: AbortSignal): Promise<T>;
}

export interface GuardianTipsClient {
  /** Whether setup tips are muted on this computer. */
  muted(signal: AbortSignal): Promise<boolean>;
  setMuted(muted: boolean, signal: AbortSignal): Promise<void>;
}

export class GuardianTipsResponseError extends Error {
  constructor() {
    super("Unexpected Guardian response");
    this.name = "GuardianTipsResponseError";
  }
}

export function createGuardianTipsClient(transport: GuardianTipsTransport): GuardianTipsClient {
  return {
    async muted(signal) {
      const body = await transport.get<unknown>(GUARDIAN_STATE_PATH, signal);
      const muted = typeof body === "object" && body !== null ? (body as { muted?: unknown }).muted : undefined;
      if (typeof muted !== "boolean") throw new GuardianTipsResponseError();
      return muted;
    },
    async setMuted(muted, signal) {
      await transport.post<unknown>(GUARDIAN_MUTE_PATH, { muted }, signal);
    },
  };
}

/** HTTP status carried by a transport error, if any. */
export function guardianRequestStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as { status?: unknown; httpStatus?: unknown };
  if (typeof record.status === "number") return record.status;
  if (typeof record.httpStatus === "number") return record.httpStatus;
  return undefined;
}

/** 404: an older gateway without the routes. 503: no Guardian on this computer (e.g. self-hosted). */
export function guardianUnavailable(error: unknown): boolean {
  const status = guardianRequestStatus(error);
  return status === 404 || status === 503;
}

export function logGuardianTipsFailure(scope: string, error: unknown): void {
  console.warn(`[guardian-tips] ${scope} failed`, error instanceof Error ? error.name : typeof error);
}
