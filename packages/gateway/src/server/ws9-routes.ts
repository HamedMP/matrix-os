import type { Hono } from "hono";
import { WS9_FLAGS, type OsViewStateResponse } from "@matrix-os/contracts";
import { listApps } from "../apps.js";
import { createAppsCreatedWatcher } from "../apps-created/watcher.js";
import { createNewAppPlacer, type NewAppPlacementRepository } from "../apps-created/placement.js";
import { FEATURE_GATE_PORT, fileTransferKilled, setWs9FeatureGateSource, ws9FlagOn } from "../os-view-state/ws9-feature-gate.js";
import { registerFileJobRoutes } from "../file-jobs/routes.js";
import { recoverInterruptedFileMoves } from "../files/recover-file-moves.js";
import { projectWriteAdmission, registerFileVersionRoutes, type ProjectWriteAdmit } from "../files/versions-routes.js";
import type { BrowserLabHandle } from "../browser-lab/routes.js";
import { registerBrowserAgentTabRoutes } from "../browser-route/agent-tab-routes.js";
import { getOptionalRequestPrincipal, readPrincipalRuntimeConfig } from "../request-principal.js";
import { registerBrowserRouteRoutes } from "../browser-route/routes.js";
import { reservedSelfPorts } from "../browser-route/egress-policy.js";
import { createFileTagsRecentsRepository } from "../files/tags-recents-repository.js";
import { registerFileTagsRecentsRoutes } from "../files/tags-recents-routes.js";
import { notifyFilesMoved, setFilesMovedListener } from "../files/files-moved.js";
import { createMovesFollower } from "../files/moves-follower.js";
import { attachBrainFileMoves, brainFileMovesFor, BRAIN_FILE_MOVES_PORT } from "../files/brain-file-moves.js";
import type { FileChangeEvent } from "../watcher.js";
// Type-only: importing the composer's values would pull the whole gateway graph into
// modules (and jsdom tests) that only need WS-9's routes.
import type { StudioV2ModuleContext, StudioV2ModuleHandle, StudioV2Port } from "./studio-v2-startup.js";

/** Same id and shape as the composer's built-in `gateway.productAnalytics` port. */
const PRODUCT_ANALYTICS_PORT: StudioV2Port<{ capture(event: string, properties: Record<string, string | number | boolean>): void }> = { id: "gateway.productAnalytics" };
import type { NewAppPlacementResult } from "../apps-created/placement.js";

/**
 * `desktop.icons.placeNew` for other gateway modules (D20 port): WS-7 personal
 * apps and WS-8 installs give a new app its Desktop icon with the New badge.
 * Absent while `studio_v2_ws9` is off.
 */
export interface DesktopIconsPlaceNewPort {
  placeNew(slug: string): Promise<NewAppPlacementResult>;
}
export const DESKTOP_ICONS_PLACE_NEW_PORT: StudioV2Port<DesktopIconsPlaceNewPort> = { id: "desktop.icons.placeNew" };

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
  browserAgentTabs?: BrowserLabHandle["agentTabs"];
  optionalPrincipal?: typeof getOptionalRequestPrincipal;
  watcher?: { on(listener: (event: FileChangeEvent) => void): void };
  osViewState?: NewAppPlacementRepository | null;
  onOsViewChanged?: (ownerId: string, state: OsViewStateResponse) => void;
  /** The project write fence for version restores (shared/recovering projects refuse as the write route does). */
  admitWrite?: ProjectWriteAdmit;
}

export interface Ws9Routes {
  close(): void;
  placer: DesktopIconsPlaceNewPort | null;
}

export function registerWs9Routes(app: Hono, deps: Ws9RouteDeps = {}): Ws9Routes {
  const env = deps.env ?? process.env;
  // D25: every check reads the feature gate at request time (stub only when no gate is provided).
  const on = (flag: string) => ws9FlagOn(flag, env);
  const workstreamOn = async () => (await on(WS9_FLAGS.umbrella)) && on(WS9_FLAGS.workstream);
  app.get("/api/ws9/flags", async (c) => {
    c.header("Cache-Control", "no-store");
    const [umbrella, workstream, routedBrowserKill, fileTransferKill] = await Promise.all([
      on(WS9_FLAGS.umbrella), on(WS9_FLAGS.workstream), on(WS9_FLAGS.routedBrowserKill), fileTransferKilled(env),
    ]);
    // A child flag is on only under its parent chain, whichever source answered.
    return c.json({
      flags: {
        [WS9_FLAGS.umbrella]: umbrella,
        [WS9_FLAGS.workstream]: umbrella && workstream,
        [WS9_FLAGS.routedBrowserKill]: routedBrowserKill,
        [WS9_FLAGS.fileTransferKill]: fileTransferKill,
      },
    });
  });

  const { homePath, ownerId, watcher, osViewState } = deps;
  const agentTabs = registerBrowserAgentTabRoutes(app, {
    agentTabs: deps.browserAgentTabs,
    enabled: workstreamOn,
    ownerId,
    optionalPrincipal: deps.optionalPrincipal ?? ((c) => getOptionalRequestPrincipal(c, readPrincipalRuntimeConfig(env))),
  });
  if (homePath) registerFileVersionRoutes(app, { homePath, enabled: workstreamOn, ...(deps.admitWrite ? { admitWrite: deps.admitWrite } : {}) });
  if (!homePath || !ownerId || !watcher || !osViewState) {
    return { close: agentTabs.close, placer: null };
  }
  const placer = createNewAppPlacer({
    repository: osViewState,
    ownerId,
    listCatalog: () => listApps(homePath),
    onChanged: (state) => deps.onOsViewChanged?.(ownerId, state),
  });
  // The watcher always runs; placing an icon asks the gate each time, so a flag flip needs no restart.
  const placeNew: typeof placer.placeNew = async (...args) => (await workstreamOn()) ? placer.placeNew(...args) : "disabled";
  const appsCreated = createAppsCreatedWatcher({ watcher, homePath, placeNew });
  void appsCreated.reconcileRecent();
  return { close: () => { agentTabs.close(); appsCreated.close(); }, placer: { placeNew } };
}

/** WS-9 entry in the Studio v2 startup composer (D18). */
/** Routed browser on: the workstream flag, and neither the kill flag nor `MATRIX_WS9_ROUTED_BROWSER=off`. */
export async function routedBrowserEnabled(env: Readonly<Record<string, string | undefined>>): Promise<boolean> {
  if (env.MATRIX_WS9_ROUTED_BROWSER?.trim().toLowerCase() === "off") return false;
  const [umbrella, workstream, killed] = await Promise.all([
    ws9FlagOn(WS9_FLAGS.umbrella, env), ws9FlagOn(WS9_FLAGS.workstream, env), ws9FlagOn(WS9_FLAGS.routedBrowserKill, env),
  ]);
  return umbrella && workstream && !killed;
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
  // A batch rename a crash interrupted is rolled back before anything can touch those files; then
  // Brain (D55), if it is already up, reconciles moves it recorded before that crash.
  try {
    const recovered = await recoverInterruptedFileMoves(ctx.homePath, ctx.ownerId, () => ctx.ports.get(BRAIN_FILE_MOVES_PORT) ?? null);
    if (recovered.rolledBack) console.warn("[ws9] Rolled back an interrupted batch rename");
    if (recovered.brainPending > 0) console.warn("[ws9] Brain file moves still pending after recovery:", recovered.brainPending);
  } catch (error: unknown) {
    console.error("[ws9] Batch rename recovery failed:", error instanceof Error ? error.name : "UnknownError");
  }
  // Product events through the composer's analytics port (read lazily; enums and counts only).
  const track = (event: string, properties: Record<string, string | number | boolean>) => {
    try {
      ctx.ports.get(PRODUCT_ANALYTICS_PORT)?.capture(event, properties);
    } catch (error: unknown) {
      console.warn("[ws9] Product event dropped:", error instanceof Error ? error.name : "UnknownError");
    }
  };
  // D25: flags come from WS-2's gate through the composer port, read lazily on each check.
  const releaseGate = setWs9FeatureGateSource(() => ctx.ports.get(FEATURE_GATE_PORT));
  const browserRoute = registerBrowserRouteRoutes({
    app: ctx.app,
    upgradeWebSocket: ctx.upgradeWebSocket,
    requirePrincipal: ctx.requirePrincipal,
    enabled: () => routedBrowserEnabled(ctx.env),
    onRouteState: (state) => track("ws9_route_state", { state }),
    // The gateway, the shell and code-server on the ports their launchers are configured with.
    selfPorts: reservedSelfPorts(ctx.env),
  });
  const routes = registerWs9Routes(ctx.app, {
    env: ctx.env,
    homePath: ctx.homePath,
    ownerId: ctx.ownerId,
    browserAgentTabs: ctx.browserAgentTabs,
    optionalPrincipal: ctx.optionalPrincipal,
    watcher: ctx.watcher,
    osViewState: ctx.osViewState,
    admitWrite: projectWriteAdmission(ctx.officeDocuments?.projectPathAdmission, (c) => ctx.requirePrincipal(c).userId),
    onOsViewChanged: (ownerId, state) => ctx.broadcastToOwner(ownerId, { type: "os-view:changed", revision: state.revision, updatedAt: state.updatedAt }),
  });
  if (routes.placer) ctx.ports.provide(DESKTOP_ICONS_PLACE_NEW_PORT, routes.placer);
  registerFileJobRoutes(ctx.app, {
    homePath: ctx.homePath,
    enabled: async () => (await ws9FlagOn(WS9_FLAGS.umbrella, ctx.env)) && ws9FlagOn(WS9_FLAGS.workstream, ctx.env),
    ownerOf: (c) => ctx.requirePrincipal(c).userId,
    onJob: (kind, outcome) => track("ws9_file_job", { kind, outcome }),
    admitWrite: projectWriteAdmission(ctx.officeDocuments?.projectPathAdmission, (c) => ctx.requirePrincipal(c).userId),
    onMoved: notifyFilesMoved,
    brainFileMoves: () => brainFileMovesFor(ctx.app),
  });
  // Tags and Recent files follow every rename the gateway commits: the rename route
  // (mounted before this module) and the batch rename above both report here.
  // A database failure is retried, then recorded in the home and replayed here on the next start.
  const follower = tagsRecents ? createMovesFollower({ homePath: ctx.homePath, apply: (ownerId, moves, moveId, late) => tagsRecents.movePaths(ownerId, moves, moveId, { merge: late }) }) : null;
  void follower?.replay().then((applied) => {
    if (applied > 0) console.warn("[ws9] Tags and recents caught up with earlier renames:", applied);
  }, (error: unknown) => {
    console.error("[ws9] Waiting renames could not be replayed:", error instanceof Error ? error.name : "UnknownError");
  });
  const stopFollowingMoves = follower ? setFilesMovedListener(follower.follow) : () => {};
  if (tagsRecents) {
    registerFileTagsRecentsRoutes(ctx.app, {
      homePath: ctx.homePath,
      repository: tagsRecents,
      ownerOf: (c) => ctx.requirePrincipal(c).userId,
      enabled: async () => (await ws9FlagOn(WS9_FLAGS.umbrella, ctx.env)) && ws9FlagOn(WS9_FLAGS.workstream, ctx.env),
    });
  }
  const releaseBrainFileMoves = attachBrainFileMoves(ctx.app, async () => {
    const port = ctx.ports.get(BRAIN_FILE_MOVES_PORT);
    if (port) return port;
    if (await ws9FlagOn("studio_v2_brain", ctx.env)) throw new Error("Brain file tracking unavailable");
    return null;
  });
  return {
    close: () => {
      releaseBrainFileMoves();
      stopFollowingMoves();
      browserRoute.close();
      routes.close();
      releaseGate();
    },
  };
}
