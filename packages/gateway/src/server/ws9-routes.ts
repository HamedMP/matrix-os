import type { Hono } from "hono";
import { WS9_FLAGS } from "@matrix-os/contracts";
import { ws9FlagEnabled } from "../os-view-state/ws9-feature-gate.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "./studio-v2-startup.js";

/**
 * WS-9 (spec 2787) gateway routes, mounted with one line in `server.ts`.
 *
 * `GET /api/ws9/flags` is a swarm-stub of WS-2 `client.flags.get` / `system.describe`
 * for the WS-9 flags only, so renderers can gate the new Desktop, Files and Browser
 * surfaces on the same server decision the routes use. It returns booleans only.
 */
export interface Ws9RouteDeps {
  env?: Readonly<Record<string, string | undefined>>;
}

export function registerWs9Routes(app: Hono, deps: Ws9RouteDeps = {}): void {
  const env = deps.env ?? process.env;
  app.get("/api/ws9/flags", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({
      flags: {
        [WS9_FLAGS.umbrella]: ws9FlagEnabled(WS9_FLAGS.umbrella, env),
        [WS9_FLAGS.workstream]: ws9FlagEnabled(WS9_FLAGS.workstream, env),
        [WS9_FLAGS.routedBrowserKill]: ws9FlagEnabled(WS9_FLAGS.routedBrowserKill, env),
        [WS9_FLAGS.fileTransferKill]: ws9FlagEnabled(WS9_FLAGS.fileTransferKill, env),
      },
    });
  });
}

/** WS-9 entry in the Studio v2 startup composer (D18). */
export async function startDesktopFilesStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  registerWs9Routes(ctx.app, { env: ctx.env });
  return {};
}
