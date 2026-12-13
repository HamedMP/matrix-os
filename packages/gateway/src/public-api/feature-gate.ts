import type { MiddlewareHandler } from "hono";
import { appOsFailure } from "@matrix-os/contracts/app-os";
import {
  StudioV2FlagValuesSchema, isKilledByEnv, parseMatrixFlagsEnv, resolveStudioV2Flags, studioV2FlagChain,
  type StudioV2Flag, type StudioV2FlagSnapshot, type StudioV2FlagValues,
} from "@matrix-os/contracts/public-api";

/**
 * The one server-side reader of Studio v2 flags on a gateway (spec 2773 F1).
 *
 * Per flag: host env kill switch (`off` wins) → `MATRIX_FLAGS` dev override →
 * the owner's platform snapshot → off. A flag is on only when its parents are.
 * The snapshot is fetched from the platform with the machine token, 5 s
 * timeout, cached 60 s; a failed refresh keeps the last good snapshot, and a
 * gateway that never fetched one reads every platform flag as off.
 */
export const FLAG_SNAPSHOT_TTL_MS = 60_000;
export const FLAG_SNAPSHOT_TIMEOUT_MS = 5_000;
/** A refused or failed fetch is retried no sooner than this, so a down platform is not hammered per request. */
export const FLAG_SNAPSHOT_RETRY_MS = 15_000;
const MAX_SNAPSHOT_BYTES = 16 * 1024;
const SAFE_HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface FeatureGateOptions {
  env: Readonly<Record<string, string | undefined>>;
  /** `PLATFORM_INTERNAL_URL`. Without it (or a handle/token) only env and `MATRIX_FLAGS` decide. */
  platformInternalUrl?: string;
  upgradeToken?: string;
  handle?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface FeatureGate {
  isEnabled(flag: StudioV2Flag): Promise<boolean>;
  snapshot(): Promise<StudioV2FlagSnapshot>;
  /** Hono middleware: 503 `unavailable` (never 404) while the flag is off. */
  require(flag: StudioV2Flag): MiddlewareHandler;
}

function platformSnapshotUrl(options: FeatureGateOptions): URL | null {
  const { platformInternalUrl, handle, upgradeToken } = options;
  if (!platformInternalUrl || !handle || !upgradeToken || !SAFE_HANDLE.test(handle)) return null;
  try {
    const base = new URL(platformInternalUrl);
    if (base.protocol !== "https:" && base.protocol !== "http:") return null;
    return new URL(`/internal/containers/${encodeURIComponent(handle)}/feature-flags`, base);
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export function createGatewayHostFeatureGate(env: FeatureGateOptions["env"], fetcher?: typeof fetch) {
  return createFeatureGate({
    env, platformInternalUrl: env.PLATFORM_INTERNAL_URL, upgradeToken: env.UPGRADE_TOKEN,
    handle: env.MATRIX_HANDLE, fetch: fetcher,
  });
}

export function createFeatureGate(options: FeatureGateOptions): FeatureGate & {
  apiPublicKey(): Promise<string | null | undefined>;
  decision(flag: StudioV2Flag): Promise<"on" | "off" | "unknown">;
} {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const devOverride = parseMatrixFlagsEnv(options.env.MATRIX_FLAGS);
  const url = platformSnapshotUrl(options);
  let lastGood: { values: StudioV2FlagValues; at: number; apiPublicKey?: string | null } | null = null;
  let lastAttemptAt = Number.NEGATIVE_INFINITY;
  let lastAttemptOk = false;
  let inFlight: Promise<void> | null = null;

  async function fetchSnapshot(): Promise<void> {
    if (!url) return;
    lastAttemptAt = now();
    lastAttemptOk = false;
    try {
      const response = await fetcher(url, {
        headers: { authorization: `Bearer ${options.upgradeToken}`, accept: "application/json" },
        signal: AbortSignal.timeout(FLAG_SNAPSHOT_TIMEOUT_MS),
        redirect: "error",
      });
      if (!response.ok) {
        console.warn("[feature-gate] platform snapshot refused", { status: response.status });
        return;
      }
      const text = await response.text();
      if (text.length > MAX_SNAPSHOT_BYTES) {
        console.warn("[feature-gate] platform snapshot too large");
        return;
      }
      const body: unknown = JSON.parse(text);
      const flags = typeof body === "object" && body !== null && "flags" in body ? body.flags : undefined;
      const parsed = StudioV2FlagValuesSchema.safeParse(flags);
      if (!parsed.success) {
        console.warn("[feature-gate] platform snapshot malformed");
        return;
      }
      const key = typeof body === "object" && body !== null && "MATRIX_API_PUBLIC_KEY" in body
        ? body.MATRIX_API_PUBLIC_KEY : undefined;
      const apiPublicKey = key === undefined ? undefined
        : typeof key === "string" && /^[A-Za-z0-9+/]{1,800}={0,2}$/.test(key) ? key : null;
      lastGood = { values: parsed.data, at: now(), apiPublicKey };
      lastAttemptOk = true;
    } catch (error: unknown) {
      console.warn("[feature-gate] platform snapshot failed", error instanceof Error ? error.name : "UnknownError");
    }
  }

  async function refreshIfStale(): Promise<void> {
    if (!url) return;
    if (inFlight) return inFlight;
    const age = now() - lastAttemptAt;
    const due = lastAttemptOk ? age >= FLAG_SNAPSHOT_TTL_MS : age >= FLAG_SNAPSHOT_RETRY_MS;
    if (!due) return;
    inFlight = fetchSnapshot().finally(() => { inFlight = null; });
    await inFlight;
  }

  async function snapshot(): Promise<StudioV2FlagSnapshot> {
    await refreshIfStale();
    const flags = resolveStudioV2Flags({ env: options.env, platform: lastGood?.values ?? null, devOverride });
    const source = lastGood === null ? "none" : lastAttemptOk ? "platform" : "last_known_good";
    return { flags, source, checkedAt: lastGood ? new Date(lastGood.at).toISOString() : null };
  }

  return {
    snapshot,
    async apiPublicKey() {
      await refreshIfStale();
      return lastGood?.apiPublicKey;
    },
    async isEnabled(flag) {
      return (await snapshot()).flags[flag];
    },
    async decision(flag) {
      await refreshIfStale();
      let missing = false;
      for (const ancestor of studioV2FlagChain(flag)) {
        const value = devOverride[ancestor] ?? lastGood?.values[ancestor];
        if (value === false || isKilledByEnv(ancestor, options.env)) return "off";
        if (value === undefined) missing = true;
      }
      if (!missing) return "on";
      return options.platformInternalUrl ? "unknown" : "off";
    },
    require(flag) {
      return async (context, next) => {
        let enabled = false;
        try { enabled = (await snapshot()).flags[flag]; }
        catch (error: unknown) {
          console.warn("[feature-gate] gate failed", error instanceof Error ? error.name : "UnknownError");
        }
        if (!enabled) {
          context.header("Cache-Control", "no-store");
          return context.json(appOsFailure("unavailable"), 503);
        }
        await next();
      };
    },
  };
}
