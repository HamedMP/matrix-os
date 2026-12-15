/**
 * The `blackboard-shell` gate on the gateway (spec 2797 → Integration wiring →
 * Flag). Effective state is the installed capability AND the PostHog flag:
 *
 * - `MATRIX_BLACKBOARD=1` is the installed-capability gate. Without it the
 *   blackboard is off and the platform is never asked.
 * - With the platform configured (`PLATFORM_INTERNAL_URL`, `UPGRADE_TOKEN`,
 *   `MATRIX_HANDLE`), the gateway asks the platform, which evaluates the flag
 *   for this machine's owner. No PostHog key lives on the machine.
 * - Without the platform (self-hosted, local dev) the capability decides.
 *
 * - Preview runtimes (`MATRIX_PREVIEW_RUNTIME=true`, written by the platform
 *   only for `preview` and `private-preview` machines, which never reach
 *   customers) are on: they exist to test unmerged work.
 *
 * Answers are cached for five minutes; failures fail closed and are retried
 * after 30 seconds, so a slow platform never holds every request.
 */
import { z } from "zod/v4";

const FLAG_PATH = "flags/blackboard-shell";
const CACHE_MS = 5 * 60_000;
const FAILURE_RETRY_MS = 30_000;
const TIMEOUT_MS = 5_000;
const MAX_BODY_BYTES = 1024;
const HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const AnswerSchema = z.strictObject({ enabled: z.boolean() });

export interface BlackboardGate {
  isEnabled(): Promise<boolean>;
}

async function readBounded(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw new Error("Flag answer too large");
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) throw new Error("Flag answer too large");
  return text;
}

export function createBlackboardGate(options: {
  env: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  now?: () => number;
}): BlackboardGate {
  const { env } = options;
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const preview = env.MATRIX_PREVIEW_RUNTIME === "true";
  const capable = env.MATRIX_BLACKBOARD?.trim() === "1";
  const platform = env.PLATFORM_INTERNAL_URL?.trim();
  const token = env.UPGRADE_TOKEN;
  const handle = env.MATRIX_HANDLE?.trim();
  const platformConfigured = Boolean(platform && token && handle && HANDLE.test(handle));
  let cached: { value: boolean; until: number } | null = null;
  let inFlight: Promise<boolean> | null = null;

  async function ask(): Promise<boolean> {
    try {
      const url = new URL(`/internal/containers/${handle}/${FLAG_PATH}`, platform);
      const response = await fetcher(url.toString(), {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Flag answer ${response.status}`);
      const answer = AnswerSchema.parse(JSON.parse(await readBounded(response)));
      cached = { value: answer.enabled, until: now() + CACHE_MS };
      return answer.enabled;
    } catch (error) {
      console.warn("[blackboard] flag check failed; treating blackboard-shell as off:", error instanceof Error ? error.name : "unknown");
      cached = { value: false, until: now() + FAILURE_RETRY_MS };
      return false;
    }
  }

  return {
    async isEnabled() {
      if (preview) return true;
      if (!capable) return false;
      if (!platformConfigured) return true;
      if (cached && now() < cached.until) return cached.value;
      inFlight ??= ask().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
