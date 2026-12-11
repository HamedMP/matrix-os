/** Register shell, system activity and terminal workspace routes after auth. */
import type { ResolveFolderProject } from "../project-folder-metadata.js";
import type { HerdrAdapter } from "../herdr/adapter.js";
import { herdrTerminalLookup } from "../herdr/register.js";
import type { CanonicalTerminalLaunch } from "../terminal/canonical-launch.js";
import type { Context, Hono } from "hono";
import type { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { readPreviewTerminalOwner } from "../auth.js";
import { createChatTerminalSessionService } from "../chat/terminal-session-service.js";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import type { ChatRepository } from "../chat/repository.js";
import type { GatewayCollaborationRuntime } from "../collaboration/wiring.js";
import { createRateLimiter } from "../security/rate-limiter.js";
import { requireRequestPrincipal, type RequestPrincipal } from "../request-principal.js";
import {
  createShellCommandRunner, createShellRoutes, createTerminalAcceptanceRoutes,
  createTerminalWindowLayoutRoutes, createTerminalWorkspaceRoutes,
  createTerminalWorkspaceProjectAdmission, SHELL_SESSION_CREATE_RATE_LIMIT,
  type ShellPreferencesStore, type TerminalWindowLayoutStore,
} from "../shell/index.js";
import { CleanupCandidateRegistry, executeCleanupAction } from "../system-activity/cleanup.js";
import { collectSystemActivity } from "../system-activity/collector.js";
import { ActivityHistoryStore, AutoCleanupPolicyStore } from "../system-activity/history.js";
import { createSystemActivityRoutes } from "../system-activity/routes.js";
import { createTerminalAgentRoutes } from "../terminal-agent/routes.js";
import type { TerminalAgentServices } from "../terminal-agent/services.js";
import { createTerminalAgentOrchestrationRoutes } from "../terminal-agent/agent-routes.js";
import { createTerminalEngineRoutes, terminalEngineRuntimeFromSocket } from "../terminal/engine-routes.js";
import { createTerminalDirectoryRoutes } from "../terminal-search/directory-routes.js";
import { createTerminalSearchRoutes } from "../terminal-search/search-routes.js";
import { getVerifiedAgentTerminalBinding } from "../terminal-agent/tab-credential.js";
import { createTerminalSpawnRoutes } from "../terminal/spawn-routes.js";
import { createTerminalAgentRegistry } from "../terminal-agent/registry.js";
import { TerminalAppearanceRepository } from "../terminal-appearance/repository.js";
import { createTerminalAppearanceRoutes, legacyTerminalAppearance } from "../terminal-appearance/routes.js";
import { TerminalThemeFiles } from "../terminal-appearance/theme-files.js";
import { createTerminalThemeRoutes } from "../terminal-appearance/theme-routes.js";
import { BUILTIN_TERMINAL_THEME_IDS } from "@matrix-os/terminal-themes";
import type { Kysely } from "kysely";
import type { ServerMessage } from "./types.js";

export interface ShellTerminalRouteOptions {
  app: Hono;
  homePath: string;
  resolveFolderProject?: ResolveFolderProject;
  managedLaunch?: CanonicalTerminalLaunch;
  terminalWorkspaceRuntime: TerminalRuntimeSocketClient;
  terminalRuntimeOwnerIds: string[];
  terminalWindowLayoutStore: TerminalWindowLayoutStore;
  shellPreferencesStore: ShellPreferencesStore;
  chatRepository: ChatRepository | null;
  canonicalChatExecutionRoots: ChatExecutionRootResolver | null;
  gatewayCollaboration: GatewayCollaborationRuntime | null;
  terminalAgentServices: TerminalAgentServices;
  /** The owner's Herdr terminals (spec 2701), so pasted files reach Herdr panes too; null when off. */
  herdrSessions?: HerdrAdapter | null;
  /** The owner database (spec 2772 B1): the terminal appearance document lives there. */
  ownerKysely?: Kysely<unknown> | null;
  /** Sends a generic event to the owner's connected clients (main `/ws`). */
  notifyOwner(ownerId: string, message: ServerMessage): void;
}

export function registerShellTerminalRoutes(options: ShellTerminalRouteOptions) {
  const { app, homePath, terminalWorkspaceRuntime, terminalRuntimeOwnerIds,
    terminalWindowLayoutStore, shellPreferencesStore, chatRepository,
    canonicalChatExecutionRoots, gatewayCollaboration, terminalAgentServices } = options;
  const shellSessionCreateRateLimiter = createRateLimiter(SHELL_SESSION_CREATE_RATE_LIMIT);
  const shellCommandRunner = createShellCommandRunner({ homePath });
  const retiredShellRegistry = {
    list: () => terminalWorkspaceRuntime.listWorkspaces(),
    create: async () => { throw new Error("Legacy terminal sessions are retired"); },
    delete: async () => { throw new Error("Legacy terminal sessions are retired"); },
  };
  const chatBoundShellRouteDeps = chatRepository
    ? {
        getPrincipal: (c: Context) => requireRequestPrincipal(c),
        listChatBoundSessionIds: (principal: RequestPrincipal, sessionIds: readonly string[]) =>
          chatRepository!.listBoundTerminalSessionIds(
            { type: "personal", ownerId: principal.userId },
            sessionIds,
          ),
      }
    : {};
  const chatBoundWorkspaceRouteDeps = chatRepository
    ? {
        listChatBoundSessionIds: (ownerScope: { type: "user" | "org"; id: string }, sessionIds: readonly string[]) =>
          chatRepository!.listBoundTerminalSessionIds(
            ownerScope.type === "org"
              ? { type: "organization", ownerId: ownerScope.id }
              : { type: "personal", ownerId: ownerScope.id },
            sessionIds,
          ),
      }
    : {};
  const shellRouteDeps = {
    homePath,
    registry: retiredShellRegistry,
    preferences: shellPreferencesStore,
    shellBackend: {
      health: async () => {
        try {
          await terminalWorkspaceRuntime.listWorkspaces();
          return { ok: true as const, code: "ok" as const };
        } catch (error) {
          console.error(
            "[gateway] terminal runtime health check failed",
            error instanceof Error ? error.name : "unknown_error",
          );
          return { ok: false as const, code: "zellij_failed" as const };
        }
      },
    },
    commandRunner: shellCommandRunner,
    sessionCreateRateLimiter: shellSessionCreateRateLimiter,
    sessionLifecycle: terminalWindowLayoutStore,
    chatTerminals: {
      prepare: async (principal: RequestPrincipal, chatId: string) => {
        if (!chatRepository || !canonicalChatExecutionRoots) {
          throw new Error("Chat terminal dependencies are unavailable");
        }
        return createChatTerminalSessionService({
          homePath,
          repository: chatRepository,
          executionRoots: canonicalChatExecutionRoots,
        }).prepare(principal, chatId);
      },
      bind: async (principal: RequestPrincipal, input: {
        chatId: string;
        runId?: string;
        sessionId: string;
        sessionCreatedAt: string;
      }) => {
        if (!chatRepository || !canonicalChatExecutionRoots) {
          throw new Error("Chat terminal dependencies are unavailable");
        }
        return createChatTerminalSessionService({
          homePath,
          repository: chatRepository,
          executionRoots: canonicalChatExecutionRoots,
        }).bind(principal, input);
      },
      authorizePaneAction: async (principal: RequestPrincipal, input: {
        chatId: string;
        sessionId: string;
        sessionCreatedAt: string;
      }) => {
        if (!chatRepository) return false;
        const binding = await chatRepository.getTerminalBinding(
          { type: "personal", ownerId: principal.userId },
          input.chatId,
          input.sessionId,
        );
        return binding?.sessionCreatedAt === input.sessionCreatedAt;
      },
      listBoundSessionIds: (principal: RequestPrincipal, sessionIds: readonly string[]) => {
        if (!chatRepository) return Promise.resolve([]);
        return chatRepository.listBoundTerminalSessionIds(
          { type: "personal", ownerId: principal.userId },
          sessionIds,
        );
      },
    },
    ...chatBoundShellRouteDeps,
  };
  const systemActivityCandidates = new CleanupCandidateRegistry();
  const systemActivityHistory = new ActivityHistoryStore({ homePath });
  const systemActivityPolicy = new AutoCleanupPolicyStore({ homePath });
  app.route("/api/system", createSystemActivityRoutes({
    collect: async (collectOptions) => {
      const policy = await systemActivityPolicy.read();
      return collectSystemActivity({
        homePath,
        collectOptions,
        candidates: systemActivityCandidates,
        cleanupGracePeriodSeconds: policy.gracePeriodSeconds,
      });
    },
    executeAction: (action) => executeCleanupAction({
      action,
      registry: systemActivityCandidates,
      history: systemActivityHistory,
    }),
    readPolicy: () => systemActivityPolicy.read(),
    savePolicy: (policy) => systemActivityPolicy.save(policy),
    readHistory: (query) => systemActivityHistory.list(query),
  }));
  const terminalWorkspaceProjectAdmission = createTerminalWorkspaceProjectAdmission({
    runtime: terminalWorkspaceRuntime,
    terminalOwnerIds: terminalRuntimeOwnerIds,
    ...(gatewayCollaboration ? {
      projectOperationAdmission: gatewayCollaboration.projectOperationAdmission,
    } : {}),
  });
  app.route("/api/terminal/engine", createTerminalEngineRoutes({
    runtime: terminalEngineRuntimeFromSocket(terminalWorkspaceRuntime),
    getPrincipal: (c) => requireRequestPrincipal(c),
    terminalOwnerIds: terminalRuntimeOwnerIds,
  }));
  app.route("/api/terminal/directory", createTerminalDirectoryRoutes({
    runtime: terminalWorkspaceRuntime,
    getPrincipal: (c) => requireRequestPrincipal(c),
    terminalOwnerIds: terminalRuntimeOwnerIds,
    ...(chatRepository
      ? {
          listChatBoundRefs: (principal: RequestPrincipal, refKeys: readonly string[]) =>
            chatRepository.listBoundTerminalSessionIds({ type: "personal", ownerId: principal.userId }, refKeys),
        }
      : {}),
  }));
  app.route("/api/terminal/appearance", createTerminalAppearanceRoutes({
    repository: options.ownerKysely ? new TerminalAppearanceRepository(options.ownerKysely) : null,
    legacy: legacyTerminalAppearance(homePath, () => shellPreferencesStore.loadGlobal()),
    getPrincipal: (c) => requireRequestPrincipal(c),
    terminalOwnerIds: terminalRuntimeOwnerIds,
    notifyOwner: (ownerId, event) => options.notifyOwner(ownerId, event),
  }));
  app.route("/api/terminal/themes", createTerminalThemeRoutes({
    files: new TerminalThemeFiles({ homePath, reservedIds: BUILTIN_TERMINAL_THEME_IDS }),
    getPrincipal: (c) => requireRequestPrincipal(c),
    terminalOwnerIds: terminalRuntimeOwnerIds,
    notifyOwner: (ownerId, event) => options.notifyOwner(ownerId, event),
  }));
  app.route("/api/terminal/search", createTerminalSearchRoutes({
    runtime: terminalWorkspaceRuntime,
    getPrincipal: (c) => requireRequestPrincipal(c),
    terminalOwnerIds: terminalRuntimeOwnerIds,
  }));
  app.route("/api/terminal", createTerminalWorkspaceRoutes({
    runtime: terminalWorkspaceRuntime,
    layoutStore: terminalWindowLayoutStore,
    resolveFolderProject: options.resolveFolderProject,
    status: terminalAgentServices.status,
    managedLaunch: options.managedLaunch,
    homePath,
    getPrincipal: (c) => requireRequestPrincipal(c),
    getPreviewTerminalOwner: readPreviewTerminalOwner,
    terminalOwnerIds: terminalRuntimeOwnerIds,
    chatTerminals: shellRouteDeps.chatTerminals,
    ...(options.herdrSessions ? { herdrTerminals: herdrTerminalLookup(options.herdrSessions) } : {}),
    ...(gatewayCollaboration ? {
      projectOperationAdmission: gatewayCollaboration.projectOperationAdmission,
    } : {}),
  }));
  const { inputActivity: terminalInputActivity, agents: terminalAgents, templates: terminalTemplates,
    verbs: terminalAgentVerbs, waiter: terminalWaiter } = terminalAgentServices;
  app.route("/api/terminal", createTerminalAgentOrchestrationRoutes({
    agents: terminalAgents,
    templates: terminalTemplates,
    launchProjects: terminalAgentServices.launchProjects,
    getPrincipal: (c) => requireRequestPrincipal(c),
    getPreviewTerminalOwner: readPreviewTerminalOwner,
    terminalOwnerIds: terminalRuntimeOwnerIds,
    projectAdmission: terminalWorkspaceProjectAdmission,
  }));
  // Spawn primitives (spec 2772 X1–X3); the registry is read here only, for labels and parents.
  app.route("/api/terminal", createTerminalSpawnRoutes({
    agentTerminal: getVerifiedAgentTerminalBinding,
    agents: terminalAgents,
    verbs: terminalAgentVerbs,
    waiter: terminalWaiter,
    registry: createTerminalAgentRegistry({ homePath }),
    workspaces: { list: () => terminalWorkspaceRuntime.listWorkspaces() },
    status: terminalAgentServices.status,
    projectAdmission: terminalWorkspaceProjectAdmission,
    getPrincipal: (c) => requireRequestPrincipal(c),
    terminalOwnerIds: terminalRuntimeOwnerIds,
  }));
  app.route("/api/terminal", createTerminalAgentRoutes({
    verbs: terminalAgentVerbs,
    describeAgent: terminalAgents.describe,
    hasOpenApproval: terminalAgentServices.hasOpenApproval,
    waiter: terminalWaiter,
    getPrincipal: (c) => requireRequestPrincipal(c),
    getPreviewTerminalOwner: readPreviewTerminalOwner,
    terminalOwnerIds: terminalRuntimeOwnerIds,
    projectAdmission: terminalWorkspaceProjectAdmission,
    isAdoptedHerdrWorkspace: async (workspaceId) => (await terminalWorkspaceRuntime.listWorkspaces({ includeHerdr: true }))
      .some((workspace) => workspace.id === workspaceId && workspace.scope === "herdr"),
  }));
  app.route("/api/terminal", createShellRoutes(shellRouteDeps));
  app.route(
    "/api/terminal/window-layouts",
    createTerminalWindowLayoutRoutes({ store: terminalWindowLayoutStore }),
  );
  const runtimeHandle = process.env.MATRIX_HANDLE ?? "";
  const terminalAcceptanceEnabled = /^pr-[1-9][0-9]{0,9}$/.test(runtimeHandle)
    && process.env.MATRIX_RUNTIME_SLOT === runtimeHandle;
  if (terminalAcceptanceEnabled) {
    app.route("/api/internal/terminal-acceptance", createTerminalAcceptanceRoutes({
      secret: () => process.env.UPGRADE_TOKEN ?? "",
      run: (input) => shellCommandRunner.run(input),
    }));
  }
  return { shellRouteDeps, terminalWorkspaceProjectAdmission,
    chatBoundWorkspaceRouteDeps, systemActivityCandidates };
}
