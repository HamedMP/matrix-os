import type { Context, Hono } from "hono";
import { TASK_LIMITS } from "@matrix-os/contracts/project-tasks";
import type { LegacyProjectOperationAdmission } from "../collaboration/project-fence.js";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../bots/integration-client.js";
import type { createProjectManager } from "../project-manager.js";
import { createBoardTaskReader } from "../tasks/board-reader.js";
import { registerTaskOperations } from "../tasks/operations.js";
import { ProjectTaskCommentRepository } from "../project-tasks/comments.js";
import { ownerActor, readOwnerMember } from "../project-tasks/members.js";
import { ProjectTaskService } from "../project-tasks/service.js";
import type { ChannelReply } from "../channels/types.js";
import type { ProjectTaskRepository } from "../project-tasks/repository.js";
import { createProjectTaskAdmission, createProjectTaskRoutes } from "../project-tasks/routes.js";
import { createProjectTaskRunSessionResolver } from "../project-tasks/agent-session.js";
import { requireRequestPrincipal } from "../request-principal.js";
import type { OwnerScope } from "../state-ops.js";
import { createTaskManager } from "../task-manager.js";
import type { WorkspaceEventPublisher } from "../workspace-event-publisher.js";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import type { CanonicalChatOrchestrator } from "../chat/orchestrator.js";
import type { ChatProviderCatalogService } from "../chat/provider-catalog.js";
import type { ChatRepository } from "../chat/repository.js";
import { createCanonicalChatService } from "../chat/service.js";
import { createLegacySessionResolver } from "../project-tasks/legacy-sessions.js";
import { ProjectTaskSessionRepository } from "../project-tasks/sessions.js";
import { createProjectChatHook } from "../project-tasks/task-chats.js";
import { ProjectTaskWork } from "../project-tasks/work.js";
import type { createWorktreeManager } from "../worktree-manager.js";
import { createTaskSessionPorts, type TaskSessionPortOptions } from "./project-task-sessions.js";

/**
 * Construct the board service once and mount its routes. Without the owner
 * database the routes still mount and answer 503, so the board never looks empty.
 */
export function registerProjectTaskRoutes(options: {
  app: Hono;
  homePath: string;
  repository: ProjectTaskRepository | null;
  projectManager: ReturnType<typeof createProjectManager>;
  eventPublisher: WorkspaceEventPublisher;
  /** Shared-project fences; null for an owner without collaboration. */
  collaboration: { projectOperationAdmission: LegacyProjectOperationAdmission } | null;
  getOwnerScope?(c: Context): OwnerScope;
  /** Push delivery for task notifications (the gateway's channel manager). */
  sendPush?(reply: ChannelReply): Promise<void> | void;
  /** Start work: worktrees, the owner chat store and orchestrator, and the terminal runtime. */
  worktreeManager: ReturnType<typeof createWorktreeManager>;
  chatRepository: ChatRepository | null;
  chatOrchestrator: CanonicalChatOrchestrator | null;
  chatExecutionRoots: ChatExecutionRootResolver | null;
  /** The provider catalog chat admission validates against; null leaves first turns to the composer. */
  chatCatalog: Pick<ChatProviderCatalogService, "getCatalog"> | null;
  terminalRuntime: TaskSessionPortOptions["terminalRuntime"];
  /** Session records of the previous task list, for their terminals. */
  legacySessions: Parameters<typeof createLegacySessionResolver>[0];
  /** Studio Tasks (`tasks.*`, spec 2797): this computer's owners and the owner's integrations; absent registers nothing. */
  assignedTasks?: { ownerIds: readonly string[]; integrations: BotIntegrationTransport | null };
}): ProjectTaskService | null {
  const admitProjectTaskWrite = createProjectTaskAdmission(options.collaboration?.projectOperationAdmission);
  const ports = createTaskSessionPorts({
    homePath: options.homePath,
    projectManager: options.projectManager,
    worktreeManager: options.worktreeManager,
    chats: options.chatRepository ? {
      service: createCanonicalChatService(options.chatRepository, {
        ...(options.chatOrchestrator ? { orchestrator: options.chatOrchestrator } : {}),
        ...(options.chatExecutionRoots ? { executionRoots: options.chatExecutionRoots } : {}),
      }),
      repository: options.chatRepository,
      ...(options.chatCatalog ? { catalog: options.chatCatalog } : {}),
    } : null,
    terminalRuntime: options.terminalRuntime,
  });
  const sessions = options.repository ? new ProjectTaskSessionRepository(options.repository.db) : null;
  const service = options.repository ? new ProjectTaskService({
    repository: options.repository,
    comments: new ProjectTaskCommentRepository(options.repository.db),
    members: async (caller) => [await readOwnerMember(options.homePath, caller.ownerScope)],
    notify: async (notification, ownerScope) => {
      // Single-owner boards: only the owner has a delivery path until organization sharing (stack 2).
      if (!options.sendPush || notification.recipient !== ownerActor(ownerScope)) return;
      await options.sendPush({
        channelId: "push", chatId: "project-tasks", ownerId: ownerScope.id, text: notification.text,
        metadata: { dedupeKey: notification.dedupeKey, projectSlug: notification.projectSlug, taskId: notification.taskId },
      });
    },
    projects: options.projectManager,
    // Read-only: the legacy files are imported once per project and left in place.
    legacyTasks: createTaskManager({ homePath: options.homePath, maxDiscoveryIds: TASK_LIMITS.tasksPerProject }),
    legacySessions: createLegacySessionResolver(options.legacySessions),
    // Board preparation (first open, legacy import) is a write behind the same fence as task writes.
    admit: (caller, project, write) => admitProjectTaskWrite(caller, project.id, write),
    publish: (event) => options.eventPublisher.publish({
      type: event.type,
      scope: { projectSlug: event.projectSlug, taskId: event.taskId },
      payload: { revision: event.revision },
    }),
    ...(sessions ? { sessions } : {}),
    ...(options.chatRepository ? { chats: ports.chats } : {}),
    agentStatus: { terminals: ports.terminals },
  }) : null;
  if (service && options.repository && options.chatRepository) {
    // Every task is a chat: project chat writes create, rename, archive, move and delete their tasks in the same transaction.
    options.chatRepository.setProjectChatHook(createProjectChatHook({
      repository: options.repository, projects: options.projectManager,
      moved: (ownerId, chatId, fromProjectId) => service.noteMoved(ownerId, chatId, fromProjectId),
    }));
    options.chatRepository.addOutboxObserver(({ owner, event }) => {
      if (owner.type !== "personal") return;
      service.chatChanged({ type: "user", id: owner.ownerId }, event.chatId, event.eventType).catch((error: unknown) => {
        console.warn("[project-tasks] chat change not applied", error instanceof Error ? error.name : typeof error);
      });
    });
  }
  const work = service && sessions ? new ProjectTaskWork({ tasks: service, sessions, ports }) : null;
  if (work && options.chatRepository) {
    options.chatRepository.setFirstTurnPreparer(async (owner, chatId, { worktree }) => owner.type === "personal"
      ? work.prepareFirstTurn({ type: "user", id: owner.ownerId }, chatId, admitProjectTaskWrite, { worktree })
      : null);
  }
  options.app.route("/", createProjectTaskRoutes({
    service,
    work,
    getOwnerScope: options.getOwnerScope ?? ((c) => ({ type: "user", id: requireRequestPrincipal(c).userId })),
    getPrincipal: (c) => requireRequestPrincipal(c),
    ...(options.chatRepository && options.repository ? {
      resolveRunSession: createProjectTaskRunSessionResolver({
        chats: options.chatRepository, projects: options.projectManager, tasks: options.repository,
      }),
    } : {}),
    ...(options.collaboration ? { projectOperationAdmission: options.collaboration.projectOperationAdmission } : {}),
  }));
  if (options.assignedTasks) {
    const { ownerIds, integrations } = options.assignedTasks;
    registerTaskOperations({
      ownerIds,
      integrations: integrations ? createBotIntegrationClient(integrations) : null,
      board: createBoardTaskReader({ projects: options.projectManager, service: () => service }),
    });
  }
  return service;
}
