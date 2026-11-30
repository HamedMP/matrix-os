/**
 * `registerPlatformFactoryLinear(deps)`: the Linear agent on the platform
 * (spec 2730 Stack B layer 1). The caller owns the database pool; `close()`
 * stops the cleanup timer and drains in-flight forwards and session-link
 * updates, never the pool.
 */
import type { Context, Hono } from "hono";
import type { Kysely } from "kysely";
import { createLinearActorResolver, type LinearActorDirectory } from "./actors.js";
import { createLinearAgentApi, type LinearAgentApi } from "./api.js";
import type { FactoryLinearConfig } from "./config.js";
import { bootstrapFactoryLinearDatabase, type FactoryLinearDatabase } from "./database.js";
import { createLinearForwarder, type RelayToMain } from "./forwarder.js";
import { FactoryLinearRepository } from "./repository.js";
import { createFactoryLinearRoutes, createLinearBackgroundTasks } from "./routes.js";
import { createLinearPeople, type LinearPeople } from "./people.js";
import { createLinearTokenSource } from "./tokens.js";

export { loadFactoryLinearConfig, type FactoryLinearConfig } from "./config.js";
export type { FactoryLinearDatabase } from "./database.js";
export { LINEAR_COPY, type LinearEventMessage, type RelayToMain } from "./forwarder.js";
export type { LinearAgentApi } from "./api.js";
export { createOwnerOrganizationMemberLookup, type LinearActorDirectory } from "./actors.js";
export type { LinearPeople, LinearPersonStatus, LinearUserLookup } from "./people.js";

export interface PlatformFactoryLinearDeps {
  db: Kysely<FactoryLinearDatabase>;
  config: FactoryLinearConfig;
  /** Clerk session → Matrix owner id. */
  resolveOwner(c: Context): Promise<string | null>;
  ownerAllowed(ownerId: string): boolean | Promise<boolean>;
  /** Runtime token of the owner's primary computer (factory computers and other slots are refused). */
  authenticateMainComputer(c: Context): Promise<{ ownerId: string } | null>;
  /** The platform relay to the owner's primary computer, with wake (the deliver route's `linear.event`). */
  relayToMain: RelayToMain;
  /** Owner email and organization members by email; omitted, every Linear author is forwarded as unknown. */
  directory?: LinearActorDirectory;
  api?: LinearAgentApi;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  startCleanup?: boolean;
}

export interface PlatformFactoryLinear {
  routes: Hono;
  repository: FactoryLinearRepository;
  /** Linear users for Control Tower's linked accounts. */
  people: LinearPeople;
  /** Settles when every accepted webhook finished its acknowledgement and relay, and every session-link update finished. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

export async function registerPlatformFactoryLinear(deps: PlatformFactoryLinearDeps): Promise<PlatformFactoryLinear> {
  await bootstrapFactoryLinearDatabase(deps.db);
  const repository = new FactoryLinearRepository(deps.db, { now: deps.now });
  const api = deps.api ?? createLinearAgentApi({ clientId: deps.config.clientId, clientSecret: deps.config.clientSecret, fetchImpl: deps.fetchImpl, now: deps.now });
  const tokens = createLinearTokenSource({ api, repository, encryptionKey: deps.config.tokenEncryptionKey, now: deps.now });
  const actors = deps.directory ? createLinearActorResolver({ api, tokens, repository, directory: deps.directory }) : undefined;
  const forwarder = createLinearForwarder({ api, tokens, relayToMain: deps.relayToMain, actors, now: deps.now, sleep: deps.sleep });
  const background = createLinearBackgroundTasks();
  const routes = createFactoryLinearRoutes({
    config: deps.config, repository, api, tokens, forwarder, actors, background, now: deps.now,
    resolveOwner: deps.resolveOwner, ownerAllowed: deps.ownerAllowed, authenticateMainComputer: deps.authenticateMainComputer,
  });
  const people = createLinearPeople({ api, tokens, repository });
  let sweeping: Promise<void> | undefined;
  const cleanup = () => {
    if (sweeping) return;
    sweeping = repository.cleanup()
      .catch((error: unknown) => console.warn("[factory-linear] cleanup failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => { sweeping = undefined; });
  };
  const timer = deps.startCleanup === false ? undefined : setInterval(cleanup, 60 * 60 * 1000);
  timer?.unref();
  return {
    routes, repository, people,
    idle: async () => { await Promise.all([forwarder.idle(), background.idle()]); },
    async close() {
      if (timer) clearInterval(timer);
      await Promise.all([forwarder.close(), background.close()]);
      await sweeping;
    },
  };
}
