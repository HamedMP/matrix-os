import type { Env, Hono } from "hono";
import { z } from "zod/v4";
import { getActiveUserMachineByHandle, getPlatformUserByHandle, getUserMachine, type PlatformDB } from "./db.js";
import {
  PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type PlatformFeatureFlag, type ServerFeatureFlags,
} from "./feature-flags/server-flags.js";
import { matchRuntimeBearerForHandle } from "./runtime-auth.js";

const Handle = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

/** Expose only Brain's rollout values to a runtime presenting its current machine bearer. */
export function registerBrainOwnerFlags<E extends Env>(app: Hono<E>, options: {
  db: PlatformDB;
  platformSecret: string | undefined;
  featureFlags?: ServerFeatureFlags;
}) {
  app.get("/internal/containers/:handle/feature-flags", async (c) => {
    c.header("Cache-Control", "no-store");
    const handle = Handle.safeParse(c.req.param("handle"));
    if (!handle.success) return c.json({ error: "Invalid handle" }, 400);
    const { db, platformSecret, featureFlags } = options;
    if (!platformSecret) return c.json({ error: "Unavailable" }, 503);
    const auth = c.req.header("authorization");
    const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
    try {
      const proof = await matchRuntimeBearerForHandle(db, handle.data, bearer, platformSecret);
      if (!proof) return c.json({ error: "Unauthorized" }, 401);
      const machine = proof.ownedMachineId ? await getUserMachine(db, proof.ownedMachineId) : null;
      const owner = proof.ownedMachineId
        ? machine && !machine.deletedAt ? machine.clerkUserId : null
        : (await getActiveUserMachineByHandle(db, handle.data))?.clerkUserId
          ?? (await getPlatformUserByHandle(db, handle.data))?.clerkId;
      if (!owner) return c.json({ error: "Unavailable" }, 503);
      const evaluate = (flag: PlatformFeatureFlag) => resolveRuntimeSwitch(featureFlags, {
        flag, whenUnconfigured: false, whenUnknown: false,
      }, { distinctId: owner });
      const [studio, brain] = await Promise.all([
        evaluate(PLATFORM_FEATURE_FLAGS.studioV2),
        evaluate(PLATFORM_FEATURE_FLAGS.studioV2Brain),
      ]);
      return c.json({ flags: { studio_v2: studio, studio_v2_brain: brain } });
    } catch (error: unknown) {
      console.warn("[brain] owner flag snapshot failed", error instanceof Error ? error.name : "UnknownError");
      return c.json({ error: "Unavailable" }, 503);
    }
  });
}
