import type { Context, MiddlewareHandler } from "hono";
import type { Kysely } from "kysely";
import { lifecycleFlagOn, type FlagReader } from "./gate.js";

export interface OwnerSettingsOptions {
  ownerDb?: Kysely<any>;
  runtimeOwnerId?: string;
  getOwnerId(c: Context): string | null;
  isInteractiveOwner?: (c: Context) => boolean;
  env?: NodeJS.ProcessEnv;
  flagOn?: FlagReader;
}

export function ownerSettingsGuard(options: OwnerSettingsOptions): MiddlewareHandler {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (!await lifecycleFlagOn(options.flagOn, options.env, "studio_v2_lifecycle")
      || (options.env?.MATRIX_RUNTIME_SLOT ?? "primary") !== "primary"
      || options.env?.MATRIX_SUBSTRATE === "owned" || !options.ownerDb || !options.runtimeOwnerId) {
      return c.json({ error: "unavailable" }, 503);
    }
    const owner = options.getOwnerId(c);
    if (!owner) return c.json({ error: "unauthorized" }, 401);
    if (owner !== options.runtimeOwnerId || !options.isInteractiveOwner?.(c)) {
      return c.json({ error: "forbidden" }, 403);
    }
    return next();
  };
}
