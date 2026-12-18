import type { Context } from "hono";
import { Hono } from "hono";
import type { Kysely, Transaction } from "kysely";
import { lockChatAgentOwner } from "../chat/agent-owner-lock.js";
import type { ChatDatabase } from "../chat/database.js";
import type { RequestPrincipal } from "../request-principal.js";
import { envRabbitFeatureGate, type RabbitFeatureGate } from "../rabbits/feature-gate.js";
import { runRabbitMigrations } from "../rabbits/migrations.js";
import { RabbitRepository } from "../rabbits/repository.js";
import { createRabbitRoutes } from "../rabbits/routes.js";
import { RabbitService, type RabbitAgentSource } from "../rabbits/service.js";
import { RabbitProfileRepository } from "../rabbits/profile-repository.js";
import { RabbitProfileService } from "../rabbits/profile-service.js";
import type { ChatAgentStore } from "../chat/agent-store.js";
import { RabbitError } from "../rabbits/errors.js";

export interface RabbitsRuntime {
  routes: Hono;
  service: RabbitService;
  close(): Promise<void>;
}

export interface StartRabbitsOptions {
  ownerDb: Kysely<ChatDatabase>;
  agents: RabbitAgentSource & Pick<ChatAgentStore, "get" | "update">;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Record<string, string | undefined>;
  featureGate?: RabbitFeatureGate;
  /** Test seam: replaces the schema migration step (single-flight either way). */
  migrate?: (db: Kysely<unknown>) => Promise<unknown>;
  /** Called once with the runtime close; lets the host drain rabbits with bot services. */
  onClose?: (close: () => Promise<void>) => void;
}

/**
 * Runs after `startBots` (rabbit status reads `bot_tasks`). With the flag off,
 * nothing is migrated or started and every rabbit route answers `disabled`.
 */
export async function startRabbits(options: StartRabbitsOptions): Promise<RabbitsRuntime> {
  const env = options.env ?? process.env;
  const gate = options.featureGate ?? envRabbitFeatureGate(env);
  const db = options.ownerDb as unknown as Kysely<unknown>;
  const repository = new RabbitRepository(db);
  const service = new RabbitService({
    repository,
    agents: options.agents,
    lockOwner: (trx: Transaction<unknown>, ownerId: string) => lockChatAgentOwner(trx as unknown as Transaction<ChatDatabase>, { type: "personal", ownerId }),
    computerLabel: env.MATRIX_COMPUTER_LABEL?.trim() || "Matrix computer",
    // A read that reconciles also retries, in the background, character edits the agent never received.
    afterReconcile: (ownerId) => { void profiles.retryPendingInstructions(ownerId); },
  });
  const owner = (ownerId: string) => ({ type: "personal" as const, ownerId });
  const profiles = new RabbitProfileService({
    rabbits: service,
    repository: new RabbitProfileRepository(db),
    agents: {
      get: (o, id) => options.agents.get(o, id),
      listArchived: (o) => options.agents.list(owner(o.ownerId), true),
      setArchived: async (o, id, baseRevision, archived) => { await options.agents.update(o, id, { baseRevision, archived }); },
      setInstructions: async (o, id, baseRevision, instructions) => { await options.agents.update(o, id, { baseRevision, instructions }); },
    },
  });
  // Migrations run once, on the first enabled request (or now, when the flag is already on),
  // so a flag that turns on later needs no restart and a flag that stays off starts nothing.
  let ready: Promise<void> | null = null;
  const ensureReady = () => {
    // Single-flight: concurrent first requests share this promise; a failure clears it so the next request retries.
    ready ??= (options.migrate ?? runRabbitMigrations)(db).then(() => {
      // After a restart: finish, in the background, the instruction syncs a crash or failed agent write left pending.
      void profiles.retryPendingInstructions();
    }, (error: unknown) => {
      ready = null;
      console.warn("[rabbits] migrations unavailable", error instanceof Error ? error.name : "UnknownError");
      throw new RabbitError("unavailable");
    });
    return ready;
  };
  const requestGate: RabbitFeatureGate = {
    async isEnabled(flag) {
      if (!(await gate.isEnabled(flag))) return false;
      await ensureReady();
      return true;
    },
  };
  try {
    if (await gate.isEnabled("studio_v2_rabbits")) await ensureReady();
  } catch (error: unknown) {
    console.warn("[rabbits] startup unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  const routes = createRabbitRoutes({
    service,
    profiles,
    gate: requestGate,
    getPrincipal: options.getPrincipal,
  });
  const runtime: RabbitsRuntime = {
    routes,
    service,
    close: async () => {
      await profiles.close();
    },
  };
  options.onClose?.(runtime.close);
  return runtime;
}
