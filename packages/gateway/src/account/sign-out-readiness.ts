import { Hono, type Context } from "hono";
import { lifecycleFlagOn, type FlagReader } from "../lifecycle/gate.js";
import {
  MAX_SIGN_OUT_ITEMS,
  SignOutReadinessSchema,
  type SignOutReadinessItem,
} from "@matrix-os/contracts/lifecycle";

/**
 * Spec 2792 LC-21: what is still on its way when the owner signs out. Each
 * source answers within 2 s or is left out of `checked`; items are capped at
 * 50. Owner only. Workstreams add sources through `sources` (one per
 * subsystem) instead of new routes.
 */
export interface SignOutReadinessSource {
  id: string;
  read(signal: AbortSignal): Promise<SignOutReadinessItem[]>;
}

const SOURCE_TIMEOUT_MS = 2_000;

export function createSignOutReadinessRoutes(options: {
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  sources: readonly SignOutReadinessSource[];
  /** WS-2 feature gate (D25); falls back to MATRIX_FLAGS when absent. */
  flagOn?: FlagReader;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}) {
  const now = options.now ?? (() => new Date());
  const routes = new Hono();
  routes.get("/api/account/sign-out-readiness", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")) {
      return c.json({ error: "unavailable" }, 503);
    }
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (!options.runtimeOwnerId) return c.json({ error: "unavailable" }, 503);
    if (owner !== options.runtimeOwnerId) return c.json({ error: "forbidden" }, 403);

    const results = await Promise.allSettled(options.sources.slice(0, 16).map(async (source) => ({
      id: source.id,
      items: await source.read(AbortSignal.timeout(SOURCE_TIMEOUT_MS)),
    })));
    const items: SignOutReadinessItem[] = [];
    const checked: string[] = [];
    for (const result of results) {
      if (result.status === "rejected") {
        console.warn("[account] sign-out readiness source failed", result.reason instanceof Error ? result.reason.name : typeof result.reason);
        continue;
      }
      checked.push(result.value.id);
      for (const item of result.value.items) if (items.length < MAX_SIGN_OUT_ITEMS) items.push(item);
    }
    const body = SignOutReadinessSchema.safeParse({ items, checked, observedAt: now().toISOString() });
    if (!body.success) {
      console.warn("[account] sign-out readiness rejected an invalid item");
      return c.json({ error: "unavailable" }, 503);
    }
    return c.json(body.data);
  });
  return routes;
}

/** The home mirror is still copying owner files up (it has not reported ready). */
export function homeMirrorReadinessSource(getStatus: () => { state: string }): SignOutReadinessSource {
  return {
    id: "home_mirror",
    async read() {
      const { state } = getStatus();
      if (state === "starting") return [{ kind: "files", label: "Your files are still syncing" }];
      if (state === "failed") return [{ kind: "files", label: "File sync stopped before finishing" }];
      return [];
    },
  };
}
