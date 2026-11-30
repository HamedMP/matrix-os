/**
 * Whether the owner may use the software factory, asked of the platform
 * (`GET /internal/factory/access`, which evaluates the `software-factory`
 * flag) with this main computer's runtime token. Control Tower's factory
 * status reports it. Answers are cached for a minute; a failed check keeps the
 * last answer, and is null (unknown) before the first success. Never throws;
 * bodies are never logged.
 */
import { FACTORY_LIMITS, FACTORY_RUNTIME_HEADERS, FactoryAccessResponseSchema, PLATFORM_FACTORY_PATHS } from "@matrix-os/contracts/factory";
import { cancelBody, readBoundedText } from "../adapters/bounded-body.js";

export const FACTORY_ACCESS_CACHE_MS = 60_000;
const MAX_RESPONSE_BYTES = 4 * 1024;

export interface FactoryPlatformAccess {
  /** True or false from the platform; null when it has never answered. */
  enabled(): Promise<boolean | null>;
}

export function createFactoryPlatformAccess(options: {
  platformUrl: string;
  runtimeToken: string;
  machineId: string;
  slot: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (message: string) => void;
}): FactoryPlatformAccess {
  const url = new URL(PLATFORM_FACTORY_PATHS.access, options.platformUrl).toString();
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(`[factory-access] ${message}`));
  let known: boolean | null = null;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<boolean | null> | null = null;

  /** Keeps the last answer for another cache window instead of asking on every status call. */
  function keepLast(): boolean | null {
    if (known !== null) checkedAt = now();
    return known;
  }

  async function check(): Promise<boolean | null> {
    try {
      const response = await fetchImpl(url, {
        headers: {
          authorization: `Bearer ${options.runtimeToken}`,
          [FACTORY_RUNTIME_HEADERS.machineId]: options.machineId,
          [FACTORY_RUNTIME_HEADERS.runtimeSlot]: options.slot,
        },
        redirect: "error",
        signal: AbortSignal.timeout(FACTORY_LIMITS.providerApiTimeoutMs),
      });
      if (!response.ok) {
        await cancelBody(response, log);
        log(`access check answered ${response.status}`);
        return keepLast();
      }
      // Counts bytes as they arrive and cancels the stream past the cap.
      const text = await readBoundedText(response, MAX_RESPONSE_BYTES, log);
      if (text === null) {
        log("access check response exceeded the size cap");
        return keepLast();
      }
      const parsed = FactoryAccessResponseSchema.safeParse(JSON.parse(text));
      if (!parsed.success) {
        log("access check response did not fit the contract");
        return keepLast();
      }
      known = parsed.data.enabled;
      checkedAt = now();
      return known;
    } catch (error: unknown) {
      log(`access check failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return keepLast();
    } finally {
      inFlight = null;
    }
  }

  return {
    async enabled() {
      if (known !== null && now() - checkedAt < FACTORY_ACCESS_CACHE_MS) return known;
      inFlight ??= check();
      return inFlight;
    },
  };
}
