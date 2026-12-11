import { readWatcherConfig } from "./watcher/watcher.js";

/**
 * Gateway -> platform calls for the Guardian (`/internal/guardian/*`), with the
 * same per-handle bearer and `x-matrix-handle` header as the VPS watcher.
 */

const REQUEST_TIMEOUT_MS = 10_000;

export interface GuardianPlatformClient {
  handle: string;
  clerkUserId: string;
  /** True only for a 2xx answer. Throws on network failure, timeout or redirect. */
  post(path: "/internal/guardian/mute" | "/internal/guardian/milestone", body: unknown, options?: { timeoutMs?: number }): Promise<boolean>;
}

export function createGuardianPlatformClient(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): GuardianPlatformClient | null {
  const config = readWatcherConfig(env);
  if (!config) return null;
  const base = config.platformUrl.replace(/\/+$/, "");
  return {
    handle: config.handle,
    clerkUserId: config.clerkUserId,
    async post(path, body, options) {
      const response = await fetchImpl(`${base}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${config.token}`,
          "x-matrix-handle": config.handle,
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(options?.timeoutMs ?? REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS)),
      });
      await response.body?.cancel();
      return response.ok;
    },
  };
}
