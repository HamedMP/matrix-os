/**
 * Coordinator composition on the owner's main computer (spec 2730
 * "Integration wiring"): the factory file registry, the coordinator, the
 * conversation (threads, delivery, card chat factory mode, Control Tower and
 * GitHub channels), Linear and Slack when the platform is configured, and the
 * kernel binding for the factory designer. The coordinator and the thread
 * service need each other, so the thread service is bound to the coordinator
 * after both exist.
 */
import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { sql } from "kysely";
import { ACTIVE_RUN_STATUSES, type RunStatus } from "@matrix-os/contracts/factory";
import { TaskIdSchema } from "@matrix-os/contracts/project-tasks";
import {
  createFactoryCoordinator, createPrincipalAccess, createRepositoryBoardPort,
  type FactoryBoardEventSource, type FactoryCoordinator, type FactoryGithubReader, type ProjectSlugLookup,
} from "../factory/coordinator/index.js";
import type { FactoryDevGithubTokenPort } from "../factory/coordinator/types.js";
import { createFactoryRegistry, type FactoryRegistry } from "../factory/files/registry.js";
import type { FactoryDeliverHandlers, FactoryRelay } from "../factory/relay/types.js";
import type { FactoryGithubTokens } from "../factory/runner/github-api.js";
import type { FactoryRepository } from "../factory/store/repository.js";
import type { FactoryDb } from "../factory/store/schema.js";
import { createFactoryConversation, type FactoryConversation } from "../factory/threads/index.js";
import type { ChatRepository } from "../chat/repository.js";
import { ProjectTaskCommentRepository } from "../project-tasks/comments.js";
import type { ProjectTaskRepository } from "../project-tasks/repository.js";
import type { ProjectTaskService } from "../project-tasks/service.js";
import { createFactoryAvatarFiles } from "../factory/identity/avatar-files.js";
import { createLinkedAccountsService } from "../factory/identity/linked-accounts.js";
import { createFactoryIdentityPlatform } from "../factory/identity/platform-client.js";
import { createEmployeeIdentityService } from "../factory/identity/service.js";
import { createFactoryChannelAdapters } from "./factory-channel-adapters.js";
import type { FactoryPlatformEnv } from "./factory-env.js";
import { createFactoryKernelBindings, type FactoryKernelBindings } from "./factory-kernel-bindings.js";
import { createFactoryMembers, type FactoryCollaborationAccess, type FactoryMembers } from "./factory-members.js";

/** Shipped role templates in the app bundle (`home/agents/roles`). */
export const SHIPPED_FACTORY_ROLES_DIR = fileURLToPath(new URL("../../../../home/agents/roles", import.meta.url));

export interface FactoryCoordinatorServicesInput {
  ownerId: string;
  homePath: string;
  store: FactoryRepository;
  /** The same owner database the store wraps (conversation delivery reads it directly). */
  db: FactoryDb;
  relay: FactoryRelay;
  projectTasks: ProjectTaskRepository;
  projects: ProjectSlugLookup;
  /** The board service (Linear and Slack intake create cards through it); null leaves those intakes off. */
  taskService: ProjectTaskService | null;
  chatRepository: ChatRepository | null;
  github: { reader: FactoryGithubReader; tokens: FactoryGithubTokens } | null;
  boardSignals: FactoryBoardEventSource;
  /** Linear and Slack need the platform; null (local test mode, missing secrets) leaves them off. */
  platform: FactoryPlatformEnv | null;
  localMode: boolean;
  /** Local test mode: the owner's development GitHub token (Control Tower setup notice). */
  devGithubToken?: FactoryDevGithubTokenPort | null;
  /** The platform's software-factory flag for the owner (outside local test mode). */
  platformAccess?: () => Promise<boolean | null>;
  /** Spec 2689 project access; null or omitted (no collaboration on this computer) leaves the owner the only member. */
  collaboration?: FactoryCollaborationAccess | null;
  shippedRolesDir?: string;
  /** Test seam: the platform fetch for identity and linked-account calls. */
  platformFetch?: typeof fetch;
  runUrl?(runId: string): string | null;
  now?(): Date;
  log(message: string, error?: unknown): void;
}

export interface FactoryCoordinatorServices {
  registry: FactoryRegistry;
  coordinator: FactoryCoordinator;
  conversation: FactoryConversation;
  /** Inbound relay handlers: runner events, GitHub, Linear and Slack events. */
  handlers: FactoryDeliverHandlers;
  routes(): Hono;
  kernelBindings: FactoryKernelBindings;
  members: FactoryMembers;
  start(): Promise<void>;
  stop(): Promise<void>;
}

const CARD_KEY = /^([A-Z][A-Z0-9]{0,9})-([0-9]{1,7})$/;

export function createFactoryCoordinatorServices(input: FactoryCoordinatorServicesInput): FactoryCoordinatorServices {
  const { ownerId, store } = input;
  const { db } = input;
  const registry = createFactoryRegistry({
    homePath: input.homePath, store, shippedRolesDir: input.shippedRolesDir ?? SHIPPED_FACTORY_ROLES_DIR,
    log: (message) => input.log(message),
  });
  const board = createRepositoryBoardPort({
    ownerId, repository: input.projectTasks, comments: new ProjectTaskCommentRepository(input.projectTasks.db), projects: input.projects,
  });
  const members = createFactoryMembers({
    ownerId, collaboration: input.collaboration ?? null, projects: input.projects, runs: store,
    // Logins people linked in Control Tower count only once verified for write access on the factory repos.
    async userForGithubLogin(login) {
      const row = await store.findPersonByGithubLogin(login);
      return row?.github_writer ? row.user_id : null;
    },
    userForLinearUser: async (linearUserId) => (await store.findPersonByLinearUser(null, linearUserId))?.user_id ?? null,
    log: input.log,
  });
  const identityPlatform = input.platform
    ? createFactoryIdentityPlatform({ ...input.platform, log: (message) => input.log(message), ...(input.platformFetch ? { fetchImpl: input.platformFetch } : {}) })
    : null;
  // Bound after the coordinator exists: avatar changes publish `employee.updated` on its event hub.
  let publishEmployee: (row: { id: string; revision: number | string }) => void = () => undefined;
  const avatars = createFactoryAvatarFiles({ homePath: input.homePath, log: (message) => input.log(message) });
  const identity = createEmployeeIdentityService({
    store, avatars, platform: identityPlatform,
    onChange: (row) => publishEmployee(row), log: (message) => input.log(message),
  });
  /** Channel checks (Slack) fail closed: an unavailable policy logs and treats the author as a non-member. */
  const isMemberOfSlug = async (userId: string | null, projectSlug: string) => {
    try {
      return await members.isMemberOfProjectSlug(userId, projectSlug);
    } catch (error) {
      input.log("factory member lookup failed; treating the author as a non-member", error);
      return false;
    }
  };
  const coordinator = createFactoryCoordinator({
    ownerId, store, registry, relay: input.relay, board,
    access: createPrincipalAccess({ ownerId, memberProjects: (userId) => members.memberProjects(userId) }),
    github: input.github?.reader ?? null,
    boardEvents: input.boardSignals.events,
    isPrimary: true, localMode: input.localMode, devGithubToken: input.devGithubToken ?? null,
    ...(input.platformAccess ? { platformAccess: input.platformAccess } : {}),
    integrations: { github: Boolean(input.github), linear: Boolean(input.platform && input.taskService), slack: Boolean(input.platform && input.taskService) },
    ...(input.runUrl ? { runUrl: input.runUrl } : {}),
    ...(input.now ? { now: input.now } : {}),
    identity,
    linkedAccounts: createLinkedAccountsService({
      ownerId, store, registry, platform: identityPlatform,
      async resolveProject(slug) {
        return (await board.resolveProject(slug))?.projectId ?? null;
      },
      projectIds: async (userId) => (userId === ownerId ? "all" : members.memberProjects(userId)),
      log: (message) => input.log(message),
    }),
    log: input.log,
  });
  publishEmployee = (row) => coordinator.events.publish({
    event: { type: "employee.updated", employeeId: row.id, revision: Number(row.revision), at: (input.now?.() ?? new Date()).toISOString() }, projectId: null,
  });
  const conversation = createFactoryConversation({
    store, db, relay: input.relay, registry,
    members: members.directory,
    cards: board,
    events: {
      publish(event) {
        void (async () => {
          const threadId = "threadId" in event ? (event as { threadId?: string }).threadId : undefined;
          const thread = threadId ? await store.getThread(threadId) : undefined;
          const run = thread?.run_id ? await store.getRun(thread.run_id) : undefined;
          coordinator.events.publish({ event, projectId: run?.project_id ?? null });
        })().catch((error: unknown) => input.log("factory live event not published", error));
      },
    },
    ...(input.chatRepository ? { chat: { chatDb: input.chatRepository.kysely, chatOutbox: input.chatRepository } } : {}),
    ...(input.github ? {
      github: {
        tokens: { token: async (repo: string, purpose) => (await input.github!.tokens.get(repo, purpose)).token },
        get appLogins() { return input.github!.reader.appLogins; },
      },
    } : {}),
    log: input.log,
  });
  conversation.setCoordinator(coordinator);
  coordinator.setThreads(conversation.coordinatorThreads);
  coordinator.setRespondEvents(conversation.respond);

  const adapters = input.platform && input.taskService
    ? createFactoryChannelAdapters({
        ownerId, platform: input.platform, store, registry, threads: conversation.threads, coordinator, tasks: input.taskService,
        isMember: isMemberOfSlug,
        identity: {
          persona: (employeeId) => identity.persona(employeeId),
          signature: (employeeId) => identity.signature(employeeId),
          ...(input.runUrl ? { runUrl: input.runUrl } : {}),
        },
        userForLinearUser: async (organizationId, linearUserId) => (await store.findPersonByLinearUser(organizationId, linearUserId))?.user_id ?? null,
        log: (message) => input.log(message),
      })
    : null;

  const handlers: FactoryDeliverHandlers = { ...conversation.deliverHandlers, ...(adapters?.handlers ?? {}), ...coordinator.handlers() };

  async function resolveCardRun(card: string): Promise<string | null> {
    let taskId: string | undefined;
    if (TaskIdSchema.safeParse(card).success) {
      taskId = card;
    } else {
      const key = CARD_KEY.exec(card.trim().toUpperCase());
      if (!key) return null;
      const row = await sql<{ id: string }>`
        SELECT t.id FROM project_tasks t
        JOIN project_board_settings b ON b.owner_id = t.owner_id AND b.project_id = t.project_id
        WHERE t.owner_id = ${ownerId} AND b.task_key = ${key[1]} AND t.number = ${Number(key[2])} AND t.deleted_at IS NULL
        LIMIT 1`.execute(input.projectTasks.db);
      taskId = row.rows[0]?.id;
    }
    if (!taskId) return null;
    const run = await store.findActiveRunForTask(taskId);
    return run && ACTIVE_RUN_STATUSES.includes(run.status as RunStatus) ? run.id : null;
  }

  const kernelBindings = createFactoryKernelBindings({
    registry, repository: store, threads: conversation.threads, resolveCardRun,
    memberCanReach: (userId, target) => members.canReach(userId, target),
    publish: (event) => coordinator.events.publish({ event, projectId: null, ownerOnly: true }),
  });

  let observer: { dispose(): void } | null = null;
  return {
    registry, coordinator, conversation, handlers, kernelBindings, members,
    routes: () => coordinator.routes(),
    async start() {
      if (input.chatRepository) observer = input.boardSignals.fromChatOutbox((sink) => input.chatRepository!.addOutboxObserver(sink as never));
      await coordinator.start();
      conversation.start();
      avatars.start();
    },
    async stop() {
      avatars.stop();
      observer?.dispose();
      observer = null;
      await coordinator.stop();
      await conversation.stop();
      adapters?.close();
    },
  };
}
