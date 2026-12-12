import { z } from "zod/v4";
import { readBoundedBody } from "../collaboration/scope-runtime-broker.js";

const PARENTS = {
  studio_v2: null,
  studio_v2_brain: "studio_v2",
  brain_company: "studio_v2_brain",
  brain_her: "studio_v2_brain",
  brain_personal_apps: "studio_v2_brain",
} as const;

export type BrainFlag = keyof typeof PARENTS;

/** Same shape as WS-2's `FeatureGate.isEnabled`. */
export interface BrainFeatureGate {
  isEnabled(flag: BrainFlag): Promise<boolean>;
}

const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

function parseMatrixFlags(raw: string | undefined): { all: boolean; on: Set<string>; off: Set<string> } {
  const on = new Set<string>();
  const off = new Set<string>();
  let all = false;
  if (typeof raw !== "string" || raw.length > MAX_MATRIX_FLAGS_ENV_CHARS) return { all, on, off };
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (!name) continue;
    if (name === "all") all = true;
    else if (name.startsWith("-")) off.add(name.slice(1));
    else on.add(name);
  }
  return { all, on, off };
}

const ProductionBrainFlags = z.object({
  flags: z.object({ studio_v2: z.boolean(), studio_v2_brain: z.boolean() }),
});
type BrainFlagValues = z.infer<typeof ProductionBrainFlags>["flags"];

const SNAPSHOT_TTL_MS = 60_000;
const SNAPSHOT_RETRY_MS = 15_000;

function snapshotUrl(env: NodeJS.ProcessEnv): URL | null {
  const { MATRIX_HANDLE: handle, PLATFORM_INTERNAL_URL: origin, UPGRADE_TOKEN: token } = env;
  if (!handle || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(handle) || !origin || !token) return null;
  const url = URL.parse(origin);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  return new URL(`/internal/containers/${handle}/feature-flags`, url);
}

function createProductionBrainSnapshot(env: NodeJS.ProcessEnv) {
  const url = snapshotUrl(env);
  let flags: BrainFlagValues | null = null;
  let refreshAt = 0;
  let inFlight: Promise<BrainFlagValues | null> | null = null;
  async function refresh(url: URL) {
    try {
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${env.UPGRADE_TOKEN}`, accept: "application/json" },
        signal: AbortSignal.timeout(5_000),
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      return ProductionBrainFlags.parse(JSON.parse(await readBoundedBody(response, 16 * 1024))).flags;
    } catch (error: unknown) {
      console.warn("[brain] owner feature flags unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }
  return async () => {
    if (!url) return null;
    if (inFlight) return inFlight;
    if (Date.now() < refreshAt) return flags;
    inFlight = refresh(url).then((next) => {
      flags = next;
      refreshAt = Date.now() + (next ? SNAPSHOT_TTL_MS : SNAPSHOT_RETRY_MS);
      return next;
    }).finally(() => { inFlight = null; });
    return inFlight;
  };
}

/** Production enablement requires the authenticated owner's platform values. Local overrides can only disable it. */
export function createBrainFeatureGate(env: NodeJS.ProcessEnv = process.env): BrainFeatureGate {
  const productionSnapshot = env.NODE_ENV === "production" ? createProductionBrainSnapshot(env) : null;
  return {
    async isEnabled(flag) {
      const parsed = parseMatrixFlags(env.MATRIX_FLAGS);
      const ownerFlags = await productionSnapshot?.();
      let current: BrainFlag | null = flag;
      while (current) {
        const on = productionSnapshot
          ? (current === "studio_v2" || current === "studio_v2_brain") && ownerFlags?.[current] === true
          : parsed.all || parsed.on.has(current);
        if (parsed.off.has(current) || !on) return false;
        current = PARENTS[current];
      }
      return true;
    },
  };
}

/** Host kill switches (`off` wins over every flag). Ingest kill stops all Brain workers and the watcher. */
export function isBrainIngestKilled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.MATRIX_BRAIN_INGEST_KILL === "1";
}
