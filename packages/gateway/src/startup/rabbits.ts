import type { Context } from "hono";
import { Hono } from "hono";
import type { Kysely, Transaction } from "kysely";
import { lockChatAgentOwner } from "../chat/agent-owner-lock.js";
import type { ChatDatabase } from "../chat/database.js";
import type { OrganizationPrecondition } from "../collaboration/organization-precondition.js";
import type { RequestPrincipal } from "../request-principal.js";
import { envRabbitFeatureGate, type RabbitFeatureGate } from "../rabbits/feature-gate.js";
import { runRabbitMigrations } from "../rabbits/migrations.js";
import { RabbitRepository } from "../rabbits/repository.js";
import { createRabbitRoutes } from "../rabbits/routes.js";
import { createRabbitTemplateStore } from "../rabbits/template-store.js";
import { RabbitService, type RabbitAgentSource } from "../rabbits/service.js";
import { RabbitProfileRepository } from "../rabbits/profile-repository.js";
import { RabbitProfileService, type RabbitInstructionAdmission } from "../rabbits/profile-service.js";
import type { ChatAgentStore } from "../chat/agent-store.js";
import { FREE_MANAGED_MODEL_ID, MATRIX_PI_CHAT_INSTANCE_ID } from "@matrix-os/contracts";
import { HatchDraftRepository } from "../rabbits/drafts.js";
import { RabbitHatchRefusedError, RabbitHatchService, type RabbitHatcher } from "../rabbits/hatch-service.js";
import { RabbitError } from "../rabbits/errors.js";
import { BotInstantiationError, ownerBotExecutor, type BotInstantiation } from "../bots/instantiation.js";
import { createBotInteractionsRepository } from "../bots/repositories/interactions.js";
import { RabbitWarrenService } from "../rabbits/warrens.js";
import { RabbitRelationshipService } from "../rabbits/relationships.js";
import { registerRabbitOperations, type RabbitOperationApproval } from "../rabbits/operations.js";
import { bootstrapEmployeeComputers, EmployeeComputerService } from "../work-computers/employee-service.js";
import { workComputerServices } from "../work-computers/platform-client.js";
import { registerRabbitEmployeeReads } from "../rabbits/employee-operations.js";

export interface RabbitsRuntime {
  routes: Hono;
  service: RabbitService;
  registerOperations(approval?: RabbitOperationApproval): void;
  registerEmployeeReads(membership: Pick<OrganizationPrecondition, "require">): void;
  close(): Promise<void>;
}

export interface StartRabbitsOptions {
  ownerDb: Kysely<ChatDatabase>;
  homePath?: string;
  destination?: Parameters<typeof registerRabbitEmployeeReads>[0]["destination"];
  agents: RabbitAgentSource & Pick<ChatAgentStore, "get" | "update">;
  getPrincipal(context: Context): RequestPrincipal;
  env?: Record<string, string | undefined>;
  featureGate?: RabbitFeatureGate;
  /**
   * Bot services, started before this module. The hatch commit uses their managed-custom instantiation, and their run
   * admission is connected to this module's instruction sync so a run never starts on instructions that are behind.
   */
  bots?: {
    instantiation?: Pick<BotInstantiation, "createHatched">;
    mailboxes?: import("../rabbits/mailboxes.js").EmployeeMailboxes;
    rabbitInstructions?: Pick<RabbitInstructionAdmission, "connect">;
  };
  /** Test seam: replaces the schema migration step (single-flight either way). */
  migrate?: (db: Kysely<unknown>) => Promise<unknown>;
  /** Test seam: replaces the bot instantiation behind the hatch commit. */
  hatcher?: RabbitHatcher;
  /** Test seam: replaces HTTP requests to the configured Store ingress. */
  templateStoreFetch?: typeof fetch;
  /** Called once with the runtime close; lets the host drain rabbits with bot services. */
  onClose?: (close: () => Promise<void>) => void;
}

export function createRabbitHatcher(instantiation?: Pick<BotInstantiation, "createHatched">): RabbitHatcher {
  return {
    async create(ownerId, input, steps) {
      if (!instantiation) throw new RabbitHatchRefusedError("unavailable");
      try {
        const result = await instantiation.createHatched(ownerId, input.draftId, {
          clientRequestId: input.clientRequestId, name: input.name, description: input.description, instructions: input.instructions,
          selection: { instanceId: MATRIX_PI_CHAT_INSTANCE_ID, model: FREE_MANAGED_MODEL_ID },
        }, steps.initialize, { resumeLegacy: input.resumeLegacy, admitReservation: steps.admitReservation });
        return { agentId: result.agent.id, operation: result.operation };
      } catch (error: unknown) {
        const code = error instanceof BotInstantiationError ? error.code : null;
        console.warn("[rabbits] hatch instantiation failed", { code: code ?? (error instanceof Error ? error.name : "UnknownError") });
        if (code === "rate_limited") throw new RabbitHatchRefusedError("capacity");
        if (code === "conflict") throw new RabbitError("conflict");
        if (code === "invalid_request") throw new RabbitHatchRefusedError("invalid_request");
        throw new RabbitError("unavailable");
      }
    },
  };
}

/**
 * Runs after `startBots` (rabbit status reads `bot_tasks`). With the flag off,
 * nothing is migrated or started and every rabbit route answers `disabled`.
 */
export async function startRabbits(options: StartRabbitsOptions): Promise<RabbitsRuntime> {
  const env = options.env ?? process.env;
  const gate = options.featureGate ?? envRabbitFeatureGate(env);
  const db = options.ownerDb as unknown as Kysely<unknown>;
  const assigned = workComputerServices(env);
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
    lockOwner: (trx: Transaction<unknown>, ownerId: string) => lockChatAgentOwner(trx as unknown as Transaction<ChatDatabase>, { type: "personal", ownerId }),
    agents: {
      get: (o, id) => options.agents.get(o, id),
      listArchived: async (o) => {
        const archived = (await options.agents.list(owner(o.ownerId), true)).filter((agent) => agent.archived);
        const hatching = await repository.unfinishedHatchIds(o.ownerId, archived.map((agent) => agent.id));
        return archived.filter((agent) => !hatching.includes(agent.id));
      },
      setArchived: async (o, id, baseRevision, archived) => { await options.agents.update(o, id, { baseRevision, archived }); },
      setInstructions: async (o, id, baseRevision, instructions) => { await options.agents.update(o, id, { baseRevision, instructions }); },
    },
  });
  // Connected whether or not the flag is on yet: run admission only asks once it has read a pending mark.
  const disconnectRunAdmission = options.bots?.rabbitInstructions?.connect((ownerId, rabbitId) => profiles.settlePendingInstructions(ownerId, rabbitId));
  const lockOwner = (trx: Transaction<unknown>, ownerId: string) => lockChatAgentOwner(trx as unknown as Transaction<ChatDatabase>, { type: "personal", ownerId });
  const drafts = new HatchDraftRepository(db, lockOwner);
  const hatcher = options.hatcher ?? createRabbitHatcher(options.bots?.instantiation);
  const hatching = { drafts, hatch: new RabbitHatchService({
    drafts, rabbits: service, hatcher, db, lockOwner, getAgent: (ownerId, rabbitId) => options.agents.get(owner(ownerId), rabbitId),
  }) };
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  let sweeping: Promise<unknown> | undefined;
  let closed = false;
  const warrens = new RabbitWarrenService(db, lockOwner);
  /** Hourly sweep of expired drafts and long-deleted warrens; never overlaps itself, and close waits for it. */
  const startSweeper = () => {
    if (sweepTimer || closed) return;
    sweepTimer = setInterval(() => {
      sweeping ??= drafts.sweep().then(() => warrens.sweep()).catch((error: unknown) => {
        console.warn("[rabbits] sweep failed", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => { sweeping = undefined; });
    }, 60 * 60 * 1000);
    sweepTimer.unref();
  };
  // Migrations run once, on the first enabled request (or now, when the flag is already on),
  // so a flag that turns on later needs no restart and a flag that stays off starts nothing.
  let ready: Promise<void> | null = null;
  const ensureReady = () => {
    // Single-flight: concurrent first requests share this promise; a failure clears it so the next request retries.
    ready ??= (options.migrate ?? runRabbitMigrations)(db).then(() => bootstrapEmployeeComputers(db)).then(() => {
      startSweeper();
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
    mailboxes: options.bots?.mailboxes,
    hatching,
    db,
    ...(options.homePath ? { homePath: options.homePath } : {}),
    templateStore: createRabbitTemplateStore(env, options.templateStoreFetch),
    warrens,
    relationships: new RabbitRelationshipService(db, lockOwner),
    gate: requestGate,
    getPrincipal: options.getPrincipal,
  });
  let releaseEmployeeReads: (() => void) | undefined;
  let releaseOperations: (() => void) | undefined;
  const runtime: RabbitsRuntime = {
    routes,
    service,
    registerOperations(approval) {
      releaseOperations ??= registerRabbitOperations({
        routes, rabbits: service, approval,
        getInteraction: createBotInteractionsRepository(ownerBotExecutor(options.ownerDb)).get,
        async ensureReady() {
          if (!await requestGate.isEnabled("studio_v2_rabbits")) throw new RabbitError("unavailable");
        },
      });
    },
    registerEmployeeReads(membership) {
      releaseEmployeeReads ??= registerRabbitEmployeeReads({
        membership, rabbits: service, profiles, computers: new EmployeeComputerService(db, assigned.provider, undefined, assigned.move),
        destination: options.destination, ready: () => requestGate.isEnabled("studio_v2_rabbits"),
      });
    },
    close: async () => {
      closed = true;
      releaseOperations?.();
      releaseOperations = undefined;
      releaseEmployeeReads?.();
      releaseEmployeeReads = undefined;
      // First, so run admission refuses instead of starting a sync against a database that is going away.
      disconnectRunAdmission?.();
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = undefined;
      await sweeping;
      await profiles.close();
    },
  };
  options.onClose?.(runtime.close);
  return runtime;
}
