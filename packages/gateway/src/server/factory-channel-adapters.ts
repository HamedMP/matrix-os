/**
 * Linear and Slack on the coordinator (spec 2730 Stack B). Both need the
 * platform (activity proxy, Slack publish), so they are wired only when this
 * main computer has its factory runtime token; local test mode leaves them
 * off. Intake handlers join the deliver route; thread adapters mirror factory
 * messages out.
 */
import { createHash } from "node:crypto";
import { CreateTaskBodySchema, ListTasksQuerySchema, UpdateTaskBodySchema, type CreateTaskBody } from "@matrix-os/contracts/project-tasks";
import { createLinearFactoryAdapter, createTaskServiceLinearBoard, type LinearTaskServicePort } from "../factory/adapters/linear/index.js";
import {
  createPlatformFactorySlackClient, createSlackIntakeHandler, createSlackThreadAdapter, type SlackIntakeOptions,
} from "../factory/adapters/slack/index.js";
import type { FactoryCoordinator } from "../factory/coordinator/index.js";
import type { FactoryRegistry } from "../factory/files/registry.js";
import type { FactoryDeliverHandler, FactoryDeliverHandlers } from "../factory/relay/types.js";
import type { FactoryRepository } from "../factory/store/repository.js";
import type { FactoryThreads } from "../factory/threads/index.js";
import type { ProjectTaskService } from "../project-tasks/service.js";
import type { FactoryPlatformEnv } from "./factory-env.js";

export interface FactoryChannelAdaptersInput {
  ownerId: string;
  platform: FactoryPlatformEnv;
  store: FactoryRepository;
  registry: FactoryRegistry;
  threads: FactoryThreads;
  coordinator: FactoryCoordinator;
  tasks: ProjectTaskService;
  /**
   * Project membership (spec 2689 project access) by the factory file's project slug. Slack and Linear
   * authors arrive as the Matrix actor the platform resolved (or null) and go through this check.
   */
  isMember(userId: string | null, projectSlug: string): Promise<boolean>;
  /** Employee persona: Slack display name and avatar, Linear signature, and the run link on Linear sessions. */
  identity?: {
    persona(employeeId: string): Promise<{ username: string; iconUrl?: string } | null>;
    signature(employeeId: string): Promise<string | null>;
    runUrl?(runId: string): string | null;
  };
  /** The owner's manual link for a Linear user the platform matched to no one. */
  userForLinearUser?(organizationId: string, linearUserId: string): Promise<string | null>;
  log(message: string): void;
}

export interface FactoryChannelAdapters {
  handlers: FactoryDeliverHandlers;
  close(): void;
}

/** The owner acting through the board service (cards the factory creates from Linear and Slack). */
function ownerTaskPort(tasks: ProjectTaskService, ownerId: string): LinearTaskServicePort {
  const caller = { ownerScope: { type: "user" as const, id: ownerId }, actor: `user:${ownerId}` as const };
  return {
    // Parse at this boundary exactly as the board routes do (defaults, limits).
    listTasks: (slug, query) => tasks.listTasks(caller, slug, ListTasksQuerySchema.parse(query)),
    createTask: (slug, body) => tasks.createTask(caller, slug, CreateTaskBodySchema.parse(body)),
    updateTask: (slug, taskId, body) => tasks.updateTask(caller, slug, taskId, UpdateTaskBodySchema.parse(body)),
    getTask: (slug, taskId) => tasks.getTask(caller, slug, taskId),
  };
}

async function factoriesWith(registry: FactoryRegistry, kind: "linear" | "slack") {
  const out: Array<{ factoryId: string; projectSlug: string; slackChannel: string | null }> = [];
  for (const summary of await registry.listFactories()) {
    const served = await registry.getFactory(summary.id);
    if (!served) continue;
    const trigger = served.definition.triggers.find((candidate) => candidate.kind === kind);
    if (!trigger) continue;
    out.push({
      factoryId: served.id, projectSlug: served.definition.project,
      slackChannel: served.definition.thread?.slackChannel ?? ("channel" in trigger ? (trigger.channel as string | undefined) ?? null : null),
    });
  }
  return out.sort((a, b) => a.factoryId.localeCompare(b.factoryId));
}

/** Slack membership. A reply answers its thread's run, whose factory version may not be the channel's current binding. */
export function slackMembership(input: Pick<FactoryChannelAdaptersInput, "store" | "registry" | "isMember">) {
  return async ({ actorId, factoryId, threadId }: { actorId: string | null; factoryId: string; threadId?: string }): Promise<boolean> => {
    const thread = threadId ? await input.store.getThread(threadId) : undefined;
    if (thread?.run_id) {
      const run = await input.store.getRun(thread.run_id);
      const owner = run ? await input.registry.getFactory(run.factory_id, run.factory_version) : null;
      return owner ? input.isMember(actorId, owner.definition.project) : false;
    }
    const served = await input.registry.getFactory(factoryId);
    return served ? input.isMember(actorId, served.definition.project) : false;
  };
}

export function createFactoryChannelAdapters(input: FactoryChannelAdaptersInput): FactoryChannelAdapters {
  const handlers: FactoryDeliverHandlers = {};
  const closers: Array<() => void> = [];
  const taskPort = ownerTaskPort(input.tasks, input.ownerId);

  const linear = createLinearFactoryAdapter({
    store: input.store,
    board: createTaskServiceLinearBoard(taskPort),
    coordinator: { claimCard: (taskId) => input.coordinator.claimCard(taskId, "linear") },
    threads: input.threads,
    members: {
      isMember: (userId, projectSlug) => input.isMember(userId, projectSlug),
      ...(input.userForLinearUser ? { userForLinearUser: input.userForLinearUser } : {}),
    },
    ...(input.identity ? { identity: { signature: input.identity.signature, ...(input.identity.runUrl ? { runUrl: input.identity.runUrl } : {}) } } : {}),
    factories: { linearFactories: async () => (await factoriesWith(input.registry, "linear")).map(({ factoryId, projectSlug }) => ({ factoryId, projectSlug })) },
    platform: input.platform,
    log: input.log,
  });
  handlers["linear.event"] = linear.handlers["linear.event"];
  input.threads.registerAdapter(linear.threadAdapter);
  closers.push(() => linear.close());

  const slackClient = createPlatformFactorySlackClient({ ...input.platform, log: input.log });
  const slackAdapter = createSlackThreadAdapter({
    store: input.store, client: slackClient,
    ...(input.identity ? { persona: input.identity.persona } : {}),
    async resolveChannel(thread) {
      const run = thread.run_id ? await input.store.getRun(thread.run_id) : undefined;
      if (!run) return null;
      const served = await input.registry.getFactory(run.factory_id, run.factory_version);
      return served?.definition.thread?.slackChannel ?? null;
    },
  });
  input.threads.registerAdapter(slackAdapter);
  closers.push(() => slackAdapter.close());
  const slackIntake = createSlackIntakeHandler({
    store: input.store, threads: input.threads, client: slackClient, adapter: slackAdapter, log: input.log,
    isMember: slackMembership(input),
    async createCard(card) {
      const served = await input.registry.getFactory(card.factoryId);
      if (!served) throw new Error("FactoryNotFound");
      return createSlackCard(taskPort, input.coordinator, served.definition.project, card);
    },
  });
  handlers["slack.event"] = slackIntake as FactoryDeliverHandler as never;

  return {
    handlers,
    close() {
      for (const close of closers) close();
    },
  };
}

/**
 * A Slack mention's card, created unassigned and assigned only after `onCreated` stores its Slack origin: an assigned
 * card is claimable by any reconcile tick, and a run started first would post its own Slack root.
 */
export async function createSlackCard(
  taskPort: Pick<LinearTaskServicePort, "createTask" | "updateTask">, coordinator: Pick<FactoryCoordinator, "startRunFromCard">,
  project: string, card: Parameters<SlackIntakeOptions["createCard"]>[0],
): Promise<{ taskId: string; runId: string | null }> {
  const { task } = await taskPort.createTask(project, {
    title: card.title, description: card.description, status: "todo",
    // The board's idempotency key format; the same Slack message always maps to the same key.
    clientRequestId: `req_slack_${createHash("sha256").update(card.retryKey).digest("hex").slice(0, 40)}`,
  } satisfies CreateTaskBody);
  await card.onCreated?.(task.id);
  const assignee = `factory:${card.factoryId}` as const;
  // A redelivered mention replays the create and finds the card already assigned.
  if (task.assignee !== assignee) await taskPort.updateTask(project, task.id, { baseRevision: task.revision, assignee });
  const claim = await coordinator.startRunFromCard(task.id, "slack");
  return { taskId: task.id, runId: claim.ok || claim.code === "run_already_active" ? claim.run.id : null };
}
