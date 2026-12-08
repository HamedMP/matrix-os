import type { Hono } from "hono";
import { WS9_FLAGS, type OsViewStateResponse } from "@matrix-os/contracts";
import { listApps } from "../apps.js";
import { createAppsCreatedWatcher } from "../apps-created/watcher.js";
import { createNewAppPlacer, type NewAppPlacementRepository } from "../apps-created/placement.js";
import { ws9FlagEnabled } from "../os-view-state/ws9-feature-gate.js";
import { registerFileVersionRoutes } from "../files/versions-routes.js";
import type { FileChangeEvent } from "../watcher.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "./studio-v2-startup.js";

/**
 * WS-9 (spec 2787) gateway wiring, mounted through the Studio v2 startup composer.
 *
 * - `GET /api/ws9/flags` is a swarm-stub of WS-2 `client.flags.get` /
 *   `system.describe` for the WS-9 flags only, so renderers gate the new
 *   Desktop, Files and Browser surfaces on the same decision the routes use.
 * - A3: new apps the agent creates get a Desktop icon with a "New" badge.
 */
export interface Ws9RouteDeps {
  env?: Readonly<Record<string, string | undefined>>;
  homePath?: string;
  ownerId?: string;
  watcher?: { on(listener: (event: FileChangeEvent) => void): void };
  osViewState?: NewAppPlacementRepository | null;
  onOsViewChanged?: (ownerId: string, state: OsViewStateResponse) => void;
}

export interface Ws9Routes {
  close(): void;
}

export function registerWs9Routes(app: Hono, deps: Ws9RouteDeps = {}): Ws9Routes {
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

  const { homePath, ownerId, watcher, osViewState } = deps;
  if (homePath) registerFileVersionRoutes(app, { homePath, enabled: () => ws9FlagEnabled(WS9_FLAGS.workstream, env) });
  if (!homePath || !ownerId || !watcher || !osViewState || !ws9FlagEnabled(WS9_FLAGS.workstream, env)) {
    return { close() {} };
  }
  const placer = createNewAppPlacer({
    repository: osViewState,
    ownerId,
    listCatalog: () => listApps(homePath),
    onChanged: (state) => deps.onOsViewChanged?.(ownerId, state),
  });
  const appsCreated = createAppsCreatedWatcher({ watcher, homePath, placeNew: placer.placeNew });
  void appsCreated.reconcileRecent();
  return { close: () => appsCreated.close() };
}

/** WS-9 entry in the Studio v2 startup composer (D18). */
export async function startDesktopFilesStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const routes = registerWs9Routes(ctx.app, {
    env: ctx.env,
    homePath: ctx.homePath,
    ownerId: ctx.ownerId,
    watcher: ctx.watcher,
    osViewState: ctx.osViewState,
    onOsViewChanged: (ownerId, state) => ctx.broadcastToOwner(ownerId, { type: "os-view:changed", revision: state.revision, updatedAt: state.updatedAt }),
  });
  return { close: () => routes.close() };
}
