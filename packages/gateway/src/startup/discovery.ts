import { Hono } from "hono";
import type { Context } from "hono";
import type { Kysely } from "kysely";
import type { DiscoveryDb } from "../discovery/database.js";
import { runDiscoveryMigrations } from "../discovery/database.js";
import { pruneDiscoveryEvents } from "../discovery/events.js";
import { createEnvDiscoveryFeatureGate, type DiscoveryFeatureGate } from "../discovery/feature-gate.js";
import { OverviewService, type OverviewSources } from "../discovery/overview-service.js";
import { createOwnerPrincipalResolver, type DiscoveryPrincipalResolver } from "../discovery/principal.js";
import { ProgrammeService, type DiscoveryRabbitsPort } from "../discovery/programme-service.js";
import { createDiscoveryRoutes } from "../discovery/routes/programmes.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { StudioV2ModuleContext, StudioV2ModuleHandle } from "../server/studio-v2-startup.js";

export const DISCOVERY_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export interface StartDiscoveryOptions {
  /** Owner Postgres. Null when the gateway runs without it: every route then answers 503. */
  kysely: Kysely<any> | null;
  /** The host computer's owner id (programme rows are scoped to it). */
  ownerId: string;
  /** Owner ids that administer Discover on this host (WS-11 replaces this). */
  ownerIds?: readonly string[];
  /** "Runs on <computer>" label. */
  hostLabel: string;
  gate?: DiscoveryFeatureGate;
  rabbits?: DiscoveryRabbitsPort | null;
  sources?: OverviewSources;
  getPrincipal?: (c: Context) => RequestPrincipal | null;
  resolveActor?: DiscoveryPrincipalResolver;
  now?: () => Date;
  sweepIntervalMs?: number;
  warn?: (event: string, error: unknown) => void;
}

export interface DiscoveryRuntime {
  routes: Hono;
  /** Null in the degraded (no database) state. */
  programmes: ProgrammeService | null;
  close(): Promise<void>;
}

const coarseWarn = (event: string, error: unknown) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError");

function unavailableRoutes(): Hono {
  const app = new Hono();
  app.all("*", (c) => c.json({ error: "unavailable" }, 503));
  return app;
}

/**
 * Composes Discover for the gateway (spec 2790 "Integration wiring"). Every
 * dependency is injected; a missing database selects the degraded 503 state
 * instead of failing gateway startup. Migrations run before routes mount, then
 * the hourly retention sweeper starts. `close()` stops timers and must run
 * before the owner pool closes.
 */
export async function startDiscovery(options: StartDiscoveryOptions): Promise<DiscoveryRuntime> {
  const warn = options.warn ?? coarseWarn;
  if (!options.ownerId) throw new Error("startDiscovery requires ownerId");
  if (!options.kysely) return { routes: unavailableRoutes(), programmes: null, close: async () => undefined };

  const db = options.kysely as unknown as DiscoveryDb;
  try {
    await runDiscoveryMigrations(db);
  } catch (error: unknown) {
    warn("discovery_migration_failed", error);
    return { routes: unavailableRoutes(), programmes: null, close: async () => undefined };
  }

  const now = options.now ?? (() => new Date());
  const host = { kind: "creator_computer" as const, label: options.hostLabel };
  const programmes = new ProgrammeService({ db, ownerId: options.ownerId, host, rabbits: options.rabbits ?? null, now, warn });
  const overview = new OverviewService(programmes, options.sources, now);
  const resolveActor =
    options.resolveActor ?? createOwnerPrincipalResolver({ ownerIds: options.ownerIds ?? [], ...(options.getPrincipal ? { getPrincipal: options.getPrincipal } : {}) });
  const routes = createDiscoveryRoutes({
    db,
    gate: options.gate ?? createEnvDiscoveryFeatureGate(),
    resolveActor,
    programmes,
    overview,
    host,
    rabbitsAvailable: Boolean(options.rabbits),
    warn,
  });

  let sweeping: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    if (sweeping) return;
    sweeping = pruneDiscoveryEvents(db, now())
      .catch((error: unknown) => warn("discovery_sweep_failed", error))
      .finally(() => {
        sweeping = null;
      });
  }, options.sweepIntervalMs ?? DISCOVERY_SWEEP_INTERVAL_MS);
  timer.unref?.();

  let closed = false;
  return {
    routes,
    programmes,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (sweeping) await sweeping;
    },
  };
}

/**
 * Discover as a Studio v2 module (gateway composer): every fallible step (migrations, the
 * flag gate) runs inside startDiscovery before the routes are mounted, which happens last.
 */
export async function startDiscoveryStudio(ctx: StudioV2ModuleContext): Promise<StudioV2ModuleHandle> {
  const discovery = await startDiscovery({
    kysely: ctx.kysely,
    ownerId: ctx.ownerId ?? "default",
    ownerIds: ctx.ownerIds,
    hostLabel: ctx.handle ?? "this computer",
    gate: createEnvDiscoveryFeatureGate(ctx.env),
    getPrincipal: (c) => ctx.optionalPrincipal(c),
  });
  ctx.app.route("/api/discovery", discovery.routes);
  return { close: () => discovery.close() };
}
