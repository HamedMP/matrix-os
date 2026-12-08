import type { Hono } from "hono";
import { WS9_FLAGS, type OsViewStateResponse } from "@matrix-os/contracts";
import { listApps } from "../apps.js";
import { createAppsCreatedWatcher } from "../apps-created/watcher.js";
import { createNewAppPlacer, type NewAppPlacementRepository } from "../apps-created/placement.js";
import { ws9FlagEnabled } from "../os-view-state/ws9-feature-gate.js";
import { registerFileVersionRoutes } from "../files/versions-routes.js";
import { registerBrowserRouteRoutes } from "../browser-route/routes.js";
import { createFileTagsRecentsRepository } from "../files/tags-recents-repository.js";
import { registerFileTagsRecentsRoutes } from "../files/tags-recents-routes.js";
import type { FileChangeEvent } from "../watcher.js";
import { defineStudioV2Port, type StudioV2ModuleContext, type StudioV2ModuleHandle } from "./studio-v2-startup.js";
import type { NewAppPlacementResult } from "../apps-created/placement.js";

/**
 * `desktop.icons.placeNew` for other gateway modules (D20 port): WS-7 personal
 * apps and WS-8 installs give a new app its Desktop icon with the New badge.
 * Absent while `studio_v2_ws9` is off.
 */
export interface DesktopIconsPlaceNewPort {
  placeNew(slug: string): Promise<NewAppPlacementResult>;
}
export const DESKTOP_ICONS_PLACE_NEW_PORT = defineStudioV2Port<DesktopIconsPlaceNewPort>("desktop.icons.placeNew");

/**
 * WS-9 (spec 2787) gateway wiring, mounted with one line in `server.ts`.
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
  placer: DesktopIconsPlaceNewPort | null;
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
    return { close() {}, placer: null };
  }
  const placer = createNewAppPlacer({
    repository: osViewState,
    ownerId,
    listCatalog: () => listApps(homePath),
    onChanged: (state) => deps.onOsViewChanged?.(ownerId, state),
  });
  const appsCreated = createAppsCreatedWatcher({ watcher, homePath, placeNew: placer.placeNew });
  void appsCreated.reconcileRecent();
  return { close: () => appsCreated.close(), placer: { placeNew: placer.placeNew } };
}

/** WS-9 entry in the Studio v2 startup composer (D18). */
/** Routed browser on: the workstream flag, and neither the kill flag nor `MATRIX_WS9_ROUTED_BROWSER=off`. */
export function routedBrowserEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return ws9FlagEnabled(WS9_FLAGS.workstream, env)
    && !ws9FlagEnabled(WS9_FLAGS.routedBrowserKill, env)
    && env.MATRIX_WS9_ROUTED_BROWSER?.trim().toLowerCase() !== "off";
}

export async function startDesktopFilesStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  // Composer contract: every fallible step first, routes last (Hono cannot unmount routes).
  // Tags/recents storage failing only leaves those two features off.
  let tagsRecents: ReturnType<typeof createFileTagsRecentsRepository> | null = null;
  if (ctx.kysely) {
    const repository = createFileTagsRecentsRepository(ctx.kysely);
    try {
      await repository.bootstrap();
      tagsRecents = repository;
    } catch (error: unknown) {
      console.error("[ws9] File tags and recents unavailable:", error instanceof Error ? error.message : String(error));
    }
  }
  const browserRoute = registerBrowserRouteRoutes({
    app: ctx.app,
    upgradeWebSocket: ctx.upgradeWebSocket,
    requirePrincipal: ctx.requirePrincipal,
    enabled: () => routedBrowserEnabled(ctx.env),
    selfPorts: [Number(ctx.env.PORT ?? 4000), Number(ctx.env.MATRIX_SHELL_PORT ?? 3000)].filter((port) => Number.isInteger(port) && port > 0),
  });
  const routes = registerWs9Routes(ctx.app, {
    env: ctx.env,
    homePath: ctx.homePath,
    ownerId: ctx.ownerId,
    watcher: ctx.watcher,
    osViewState: ctx.osViewState,
    onOsViewChanged: (ownerId, state) => ctx.broadcastToOwner(ownerId, { type: "os-view:changed", revision: state.revision, updatedAt: state.updatedAt }),
  });
  if (routes.placer) ctx.ports.provide(DESKTOP_ICONS_PLACE_NEW_PORT, routes.placer);
  if (tagsRecents) {
    registerFileTagsRecentsRoutes(ctx.app, {
      homePath: ctx.homePath,
      repository: tagsRecents,
      ownerOf: (c) => ctx.requirePrincipal(c).userId,
      enabled: () => ws9FlagEnabled(WS9_FLAGS.workstream, ctx.env),
    });
  }
  return {
    close: () => {
      browserRoute.close();
      routes.close();
    },
  };
}
