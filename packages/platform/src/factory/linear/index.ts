/**
 * `registerPlatformFactoryLinear(deps)`: the Linear agent on the platform
 * (spec 2730 Stack B layer 1). The caller owns the database pool; `close()`
 * stops the cleanup timer and drains in-flight forwards and session-link
 * updates, never the pool.
 */
import type { Context, Hono } from "hono";
import type { Kysely } from "kysely";
import { withAccountDeletionOwnerLock } from "../../account-deletion/admission.js";
import { wrapPlatformDb } from "../../database/transaction-scope.js";
import type { PlatformDatabase } from "../../db.js";
import { createLinearActorResolver, type LinearActorDirectory } from "./actors.js";
import { createLinearAgentApi, type LinearAgentApi } from "./api.js";
import type { FactoryLinearConfig } from "./config.js";
import { bootstrapFactoryLinearDatabase, type FactoryLinearDatabase } from "./database.js";
import { createLinearForwarder, type RelayToMain } from "./forwarder.js";
import { recoverLinearEvents } from "./outbox.js";
import { FactoryLinearRepository } from "./repository.js";
import { createFactoryLinearRoutes, createLinearBackgroundTasks, FactoryLinearOwnerBlockedError } from "./routes.js";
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
  /** Account deletion configuration (`ACCOUNT_DELETION_SECRET`); defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  startCleanup?: boolean;
  /** Recover acknowledged events left undelivered by a stopped instance; defaults to `startCleanup`. */
  startRecovery?: boolean;
}

export interface PlatformFactoryLinear {
  routes: Hono;
  repository: FactoryLinearRepository;
  /** Linear users for Control Tower's linked accounts. */
  people: LinearPeople;
  /** Settles when every accepted webhook finished its acknowledgement and relay, and every session-link update finished. */
  idle(): Promise<void>;
  /** One outbox recovery sweep (the timer runs it); returns how many events were resumed. */
  recoverPending(): Promise<number>;
  close(): Promise<void>;
}

/** How often an instance looks for acknowledged events whose holder stopped. */
const RECOVERY_INTERVAL_MS = 30_000;

export async function registerPlatformFactoryLinear(deps: PlatformFactoryLinearDeps): Promise<PlatformFactoryLinear> {
  await bootstrapFactoryLinearDatabase(deps.db);
  const repository = new FactoryLinearRepository(deps.db, { now: deps.now });
  const api = deps.api ?? createLinearAgentApi({ clientId: deps.config.clientId, clientSecret: deps.config.clientSecret, fetchImpl: deps.fetchImpl, now: deps.now });
  const tokens = createLinearTokenSource({ api, repository, encryptionKey: deps.config.tokenEncryptionKey, now: deps.now });
  const actors = deps.directory ? createLinearActorResolver({ api, tokens, repository, directory: deps.directory }) : undefined;
  const forwarder = createLinearForwarder({
    api, tokens, relayToMain: deps.relayToMain, actors, now: deps.now, sleep: deps.sleep,
    outbox: {
      complete: (organizationId, eventId) => repository.completeEventDelivery(organizationId, eventId),
      hasEarlierPending: (organizationId, sessionId, eventId) => repository.hasEarlierPendingEvent(organizationId, sessionId, eventId),
    },
  });
  // The platform's own deletion fence on the same pool; this wrapper never closes it.
  const platformDb = wrapPlatformDb(deps.db as unknown as Kysely<PlatformDatabase>, deps.db as unknown as Kysely<PlatformDatabase>, Promise.resolve(), async () => undefined);
  const background = createLinearBackgroundTasks();
  const routes = createFactoryLinearRoutes({
    config: deps.config, repository, api, tokens, forwarder, actors, background, now: deps.now,
    withOwnerAdmission: (ownerId, work) => withAccountDeletionOwnerLock(platformDb, ownerId, async (trx, admission) => {
      if (!admission.newWorkAllowed) throw new FactoryLinearOwnerBlockedError();
      return work(repository.withExecutor(trx.executor as unknown as Kysely<FactoryLinearDatabase>));
    }, deps.env),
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
  const recoverPending = () => recoverLinearEvents({ repository, forwarder, encryptionKey: deps.config.tokenEncryptionKey });
  let recovering: Promise<unknown> | undefined;
  const recover = () => {
    if (recovering) return;
    recovering = recoverPending()
      .catch((error: unknown) => console.warn("[factory-linear] recovery failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => { recovering = undefined; });
  };
  const recoveryTimer = (deps.startRecovery ?? deps.startCleanup !== false) ? setInterval(recover, RECOVERY_INTERVAL_MS) : undefined;
  recoveryTimer?.unref();
  if (recoveryTimer) recover();
  return {
    routes, repository, people,
    idle: async () => { await Promise.all([forwarder.idle(), background.idle()]); },
    recoverPending,
    async close() {
      if (timer) clearInterval(timer);
      if (recoveryTimer) clearInterval(recoveryTimer);
      await recovering;
      await Promise.all([forwarder.close(), background.close()]);
      await sweeping;
    },
  };
}
