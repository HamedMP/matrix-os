import { createGrowthGate } from '../growth/flags.js';
import { createProjectSetupRoutes } from "../chat/project-setup-routes.js";
import { ProjectSetupService } from "../chat/project-setup-service.js";
import { openProjectSetupWorkspace } from "../chat/project-setup-workspace.js";
import type { LoadProjectSetupMcpServices } from "../chat/project-setup-interview-context.js";
import { createRoutineActionOwnerRoutes } from "../bots/routine-action-routes.js";
import { registerRoutineOriginHttp } from "./routine-origin-routes.js";
import { createRoutineCliExecutionRoutes } from "../bots/routine-cli-routes.js";
import { RoutineCliError } from "../bots/routine-cli-errors.js";
import { createRoutineCliDestinationRoutes } from "../bots/routine-cli-destination-routes.js";
import { createBrowserGrantRoutes } from "../chat/browser-grant-routes.js";
import { createAgentThreadChatRoutes } from "../chat/agent-thread-chat-routes.js";
import { registerWs5ChatRoutes } from "../chat/ws5-chat-routes.js";
import { processRuntimeIdentity, registerChatExpectedTargetGuard, type RuntimeIdentitySource } from "../chat/expected-target.js";
import type { BrowserApprovalControl } from "../chat/browser-approval-control.js";
/** Mount canonical Chat, provider and collaboration routes after startup. */
import { createChatNavigationRepository } from "../chat/navigation-repository.js";
import type { Context, Hono } from "hono";
import { homedir } from "node:os";
import type { Kysely } from "kysely";
import { createNodeWebSocket } from "@hono/node-ws";
import { AiProviderService } from "../ai-providers/service.js";
import { createAiProviderRoutes } from "../ai-providers/routes.js";
import type { ProviderSettingsStoreWriter } from "../ai-providers/provider-settings-store.js";
import type { GmailAccountRow } from "../chat/jev-recipe-authority.js";
import { createManagedCreditOwnerAuthorization } from "../ai-providers/provider-managed-credit-authorization.js";
import { readFirstRunNativeModels, readFirstRunProviderChoices } from "../ai-providers/first-run-provider-choices.js";
import { createNativeLoginAdoptionRoutes } from "../ai-providers/native-login-adoption-routes.js";
import { createProviderSettingsRoutes } from "../ai-providers/provider-settings-routes.js";
import { createHarnessDiscoveryRuntime } from "../ai-providers/harness-discovery-runtime.js";
import { createChatAgentRoutes } from "../chat/agent-routes.js";
import { registerLocalChatImports } from "../chat/local-import/runtime.js";
import type { R2Client } from "../sync/r2-client.js";
import { createBotContinuationAdmitter } from "../bots/continuations.js";
import { createBotRoutes } from "../bots/routes.js";
import type { BotServices } from "../startup/bots.js";
import { registerCanonicalChatEventHttpRoute } from "../chat/event-http-route.js";
import { registerCanonicalChatEventWebSocketRoute } from "../chat/event-websocket-route.js";
import { createGatewayChatEventStream } from "../chat/gateway-event-stream.js";
import type { CanonicalChatOrchestrator } from "../chat/orchestrator.js";
import { createChatProviderRoutes } from "../chat/provider-routes.js";
import { createGatewayChatProviderCatalog } from "../chat/runtime-provider-catalog.js";
import { createCanonicalChatRuntime } from "../chat/runtime.js";
import { createCanonicalChatRoutes } from "../chat/routes.js";
import { createChatUsageRoutes, type ChatUsageRuntime } from "../chat-usage-routes.js";
import { withChatUsageDeletion } from "../chat-usage-deletion.js";
import { createCanonicalChatService, createUnavailableCanonicalChatService } from "../chat/service.js";
import { ChatSharing } from "../chat/sharing.js";
import { createChatSharingRoutes } from "../chat/sharing-routes.js";
import { ChatCredentialRepository } from "../chat/credential-repository.js";
import { createChatCredentialRoutes } from "../chat/credential-routes.js";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import type { OwnerToolOutputProjection } from "../chat/owner-tool-output.js";
import type { ChatRepository } from "../chat/repository.js";
import { createDiscussionOnlyChatExecutionGuard } from "../collaboration/chat-scope.js";
import type { GatewayCollaborationConfigurationFailure, GatewayCollaborationRuntime } from "../collaboration/wiring.js";
import { getOptionalRequestPrincipal, isInteractiveOwnerPrincipal, requireRequestPrincipal } from "../request-principal.js";
import { createSideChatRoutes } from "../chat/side-chat-routes.js";
import { SideChatRepository } from "../chat/side-chat-repository.js";
import { generateSideChatText } from "../chat/side-chat-generation.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import { registerOwnerCollaborationRoutes } from "../startup/collaboration.js";
import type { AppOsTerminal } from "../app-os/dispatch.js";
import { registerResumeFactsOperation, type TerminalNativeSessionFactsReader } from "../chat/resume-facts.js";
import { ChatResumeFactsRepository } from "../chat/resume-facts-repository.js";
import type { ResolveFolderProject } from "../project-folder-metadata.js";

export interface CollaborationChatRouteOptions {
  app: Hono;
  homePath: string;
  fundedCredentialProvider?: MatrixFundedCredentialProvider;
  browserApprovals?: BrowserApprovalControl;
  upgradeWebSocket: ReturnType<typeof createNodeWebSocket>["upgradeWebSocket"];
  canonicalChatEventStream: ReturnType<typeof createGatewayChatEventStream> | null;
  chatRepository: ChatRepository | null;
  gatewayCollaboration: GatewayCollaborationRuntime | null;
  collaborationFailClosedReason: GatewayCollaborationConfigurationFailure | null;
  canonicalChatOrchestrator: CanonicalChatOrchestrator | null;
  canonicalChatExecutionRoots: ChatExecutionRootResolver | null;
  listProjectSetupMcpServices?: LoadProjectSetupMcpServices;
  canonicalChatCollaborationGuard: ReturnType<typeof createDiscussionOnlyChatExecutionGuard> | null;
  projectOwnerToolOutput: OwnerToolOutputProjection;
  canonicalChatRuntime: Awaited<ReturnType<typeof createCanonicalChatRuntime>> | null;
  canonicalChatProviderCatalog: ReturnType<typeof createGatewayChatProviderCatalog>["catalog"];
  aiProviderService: AiProviderService;
  providerSettingsStore: ProviderSettingsStoreWriter;
  ownerDb?: Kysely<any> | null;
  harnessDiscoveryEnabled?: () => Promise<boolean>;
  firstRunProviderCatalog?: ReturnType<typeof createGatewayChatProviderCatalog>["catalog"];
  firstRunProviderAdoptionEnabled?: () => Promise<boolean>;
  invalidateNativeLoginCatalog?: (ownerId: string, harness: "claude" | "codex") => void;
  syncR2?: R2Client | null;
  runtimeOwnerId?: string;
  resolveFolderProject?: ResolveFolderProject;
  runtimeSlot?: string;
  /** This computer, checked against a Chat write's expected target; `MATRIX_MACHINE_ID`/`MATRIX_RUNTIME_SLOT` by default. */
  runtimeIdentity?: RuntimeIdentitySource;
  credentialKey?: Buffer;
  runtimeOwnerIds: readonly string[];
  listGmailAccounts?: (ownerId: string) => Promise<readonly GmailAccountRow[]>;
  botServices?: BotServices;
  chatUsage?: ChatUsageRuntime;
  /** The canonical terminal runtime, read by Copy resume command for a pane's incarnation. */
  terminal?: AppOsTerminal | null;
  /** WS-1's native session reader and the computer id it keys by; absent until its producer is mounted. */
  terminalNativeSessions?: { computerId: string; read: TerminalNativeSessionFactsReader };
}

export function registerCollaborationChatRoutes(options: CollaborationChatRouteOptions): { close(): Promise<void> } {
  const { app, upgradeWebSocket, canonicalChatEventStream, chatRepository,
    gatewayCollaboration, collaborationFailClosedReason, canonicalChatOrchestrator,
    canonicalChatExecutionRoots, canonicalChatCollaborationGuard, projectOwnerToolOutput,
    canonicalChatRuntime, canonicalChatProviderCatalog, aiProviderService,
    providerSettingsStore, listGmailAccounts, botServices } = options;
  // First: a Chat write meant for another owner or computer is refused before any Chat router sees it (spec 2798 §3.6).
  registerChatExpectedTargetGuard(app, { getPrincipal: requireRequestPrincipal, runtimeIdentity: options.runtimeIdentity });
  if (canonicalChatEventStream) {
    registerCanonicalChatEventWebSocketRoute({
      app,
      upgradeWebSocket,
      getPrincipal: (context) => requireRequestPrincipal(context as Context),
      stream: canonicalChatEventStream,
    });
    registerCanonicalChatEventHttpRoute({
      app,
      getPrincipal: (context) => requireRequestPrincipal(context as Context),
      stream: canonicalChatEventStream,
    });
  }
  app.route("/", createChatSharingRoutes(chatRepository ? new ChatSharing(chatRepository.kysely) : null));
  app.route("/", createChatCredentialRoutes({
    repository: chatRepository ? new ChatCredentialRepository(chatRepository.kysely,
      options.credentialKey, options.runtimeOwnerIds) : null,
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  registerOwnerCollaborationRoutes({ app, upgradeWebSocket, gatewayCollaboration, collaborationFailClosedReason });
  const localImports = registerLocalChatImports({ app, repository: chatRepository, storage: options.syncR2,
    runtimeOwnerId: options.runtimeOwnerId, runtimeSlot: options.runtimeSlot, getPrincipal: c => requireRequestPrincipal(c),
    // swarm-stub: env growth gate until the composer port reaches chat routes (#4193).
    ...(options.homePath ? { chatgptExports: { homePath: options.homePath, enabled: createGrowthGate({ env: process.env }) } } : {}) }); // ws16 D2
  app.route("/", createSideChatRoutes({
    repository: chatRepository ? new SideChatRepository(chatRepository.kysely) : null,
    getPrincipal: c => requireRequestPrincipal(c),
    generate: (prompt, signal) => generateSideChatText(options, prompt, signal),
  }));
  app.route("/", createBrowserGrantRoutes({ control: options.browserApprovals, getPrincipal: c => requireRequestPrincipal(c) }));
  // Ahead of the canonical routes so their `/api/chats/*` wire-version middleware never applies to it.
  app.route("/", createAgentThreadChatRoutes({ database: chatRepository?.kysely ?? null, getPrincipal: c => requireRequestPrincipal(c) }));
  registerWs5ChatRoutes({
    app, chatRepository, orchestrator: canonicalChatOrchestrator, getPrincipal: requireRequestPrincipal,
    recordMemoryUsage: canonicalChatRuntime?.recordMemoryUsage, providerCatalog: canonicalChatProviderCatalog,
    ...(options.homePath && options.runtimeOwnerId && canonicalChatExecutionRoots && canonicalChatOrchestrator ? { approvalDiff: {
      homePath: options.homePath, ownerId: options.runtimeOwnerId, roots: canonicalChatExecutionRoots,
      readTarget: (owner, refs) => canonicalChatOrchestrator.readApprovalFileTarget(owner, refs),
    } } : {}),
  });
  const homePath = options.homePath;
  app.route("/", createProjectSetupRoutes({
    service: chatRepository && canonicalChatExecutionRoots && homePath
      ? new ProjectSetupService({ repository: chatRepository, executionRoots: canonicalChatExecutionRoots, homePath,
        openWorkspace: (owner, projectId) => openProjectSetupWorkspace(canonicalChatExecutionRoots, homePath, owner, projectId, options.listProjectSetupMcpServices),
        ...(canonicalChatOrchestrator ? { generation: { repository: chatRepository, orchestrator: canonicalChatOrchestrator, catalog: canonicalChatProviderCatalog } } : {}) })
      : null,
    getPrincipal: c => requireRequestPrincipal(c),
  }));
  app.route("/", createChatUsageRoutes({ ownerId: options.runtimeOwnerId ?? null,
    getPrincipal: c => requireRequestPrincipal(c), getRuntime: () => options.chatUsage }));
  const chatService = chatRepository
        ? createCanonicalChatService(chatRepository, {
          ...(botServices ? { navigation: createChatNavigationRepository(chatRepository.kysely) } : {}),
          projectOwnerToolOutput,
          ...(canonicalChatOrchestrator ? { orchestrator: canonicalChatOrchestrator } : {}),
          ...(canonicalChatExecutionRoots ? { executionRoots: canonicalChatExecutionRoots } : {}),
          ...(canonicalChatCollaborationGuard ? { collaborationGuard: canonicalChatCollaborationGuard } : {}),
          ...(gatewayCollaboration?.projectChatAssignments
            ? { projectAssignments: gatewayCollaboration.projectChatAssignments }
            : {}),
        })
      : createUnavailableCanonicalChatService();
  app.route("/", createCanonicalChatRoutes({
    service: options.chatUsage ? withChatUsageDeletion(chatService, options.chatUsage.classifier) : chatService,
    folderProject: options.runtimeOwnerId && options.resolveFolderProject
      ? { ownerId: options.runtimeOwnerId, resolve: options.resolveFolderProject } : undefined,
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  registerRoutineOriginHttp({ app, bots: botServices, repository: chatRepository, orchestrator: canonicalChatOrchestrator });
  app.route("/", createRoutineActionOwnerRoutes({ actions: botServices?.routineCli ?? null, getPrincipal: requireRequestPrincipal }));
  app.route("/", createRoutineCliExecutionRoutes({ requests: { execute: input => {
    if (!botServices?.routineCli) throw new RoutineCliError("unavailable"); return botServices.routineCli.execute(input);
  } } }));
  app.route("/", createRoutineCliDestinationRoutes({ targets: botServices?.routineDestination ?? null, getPrincipal: requireRequestPrincipal }));
  app.route("/", createBotRoutes({
    ...(botServices ? {
      recipes: botServices.recipes,
      routines: botServices.routines,
      botChats: botServices.botChats,
      tasks: botServices.tasks,
      instantiation: botServices.instantiation,
      recovery: botServices.recovery,
      interactions: botServices.interactions,
      memory: botServices.memory,
      grants: botServices.grants,
      authority: botServices.authority,
      providerConnections: botServices.providerConnections,
      chatgptPlanPeers: botServices.chatgptPlanPeers,
    } : {}),
    ...(botServices && chatRepository && canonicalChatOrchestrator ? {
      admitContinuation: createBotContinuationAdmitter({ repository: chatRepository, orchestrator: canonicalChatOrchestrator }),
    } : {}),
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  app.route("/", createChatAgentRoutes({
    recovery: botServices?.recovery,
    botRecipes: botServices?.recipes,
    personality: { homePath: options.homePath, runtimeOwnerId: options.runtimeOwnerId },
    mailboxes: botServices?.mailboxes,
    ...(canonicalChatRuntime && chatRepository ? {
      agents: canonicalChatRuntime.agents,
      context: canonicalChatRuntime.context,
      recipes: canonicalChatRuntime.recipes,
      repository: chatRepository,
    } : {}),
    enabled: () => true,
    catalog: canonicalChatProviderCatalog,
    listGmailAccounts,
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  app.route("/", createChatProviderRoutes({
    catalog: canonicalChatProviderCatalog,
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  app.route("/api/ai", createAiProviderRoutes({
    service: aiProviderService,
    canReadMatrixConnections: (c) => Boolean(options.runtimeOwnerId) && requireRequestPrincipal(c).userId === options.runtimeOwnerId,
    canAccessUpstreamPreference: (c) => Boolean(options.runtimeOwnerId) && requireRequestPrincipal(c).userId === options.runtimeOwnerId,
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  const runtimeIdentity = options.runtimeIdentity ?? processRuntimeIdentity;
  const harnessDiscovery = createHarnessDiscoveryRuntime({
    db: options.ownerDb ?? null, ownerId: options.runtimeOwnerId ?? null,
    home: homedir(), configHome: options.homePath, path: process.env.PATH, nodePrefix: process.env.MATRIX_NODE_PREFIX,
    scope() {
      const { machineId, runtimeSlot } = runtimeIdentity();
      return options.runtimeOwnerId && machineId ? { ownerId: options.runtimeOwnerId, machineId, runtimeSlot } : null;
    },
  });
  app.route("/api/ai", createProviderSettingsRoutes({
    store: providerSettingsStore,
    runtimeIdentity, harnessDiscovery,
    harnessDiscoveryEnabled: async () => process.getuid?.() !== 0 && await options.harnessDiscoveryEnabled?.() === true,
    canEditHarnessPaths: (c) => {
      const principal = requireRequestPrincipal(c);
      return principal.userId === options.runtimeOwnerId && isInteractiveOwnerPrincipal(c, principal, { allowLocalOwner: true });
    },
    canReadManagedCredit: createManagedCreditOwnerAuthorization(options.runtimeOwnerId, requireRequestPrincipal),
    canReadNativeAccountMetadata: (c) => Boolean(options.runtimeOwnerId) && requireRequestPrincipal(c).userId === options.runtimeOwnerId,
    canAccessUpstreamPreference: (c) => Boolean(options.runtimeOwnerId) && requireRequestPrincipal(c).userId === options.runtimeOwnerId,
    getPrincipal: (c) => requireRequestPrincipal(c),
  }));
  const prepareNativeLoginAdoption = providerSettingsStore.prepareNativeLoginAdoption?.bind(providerSettingsStore);
  const applyNativeLoginAdoption = providerSettingsStore.applyNativeLoginAdoption?.bind(providerSettingsStore);
  const reconcileNativeLoginAdoption = providerSettingsStore.reconcileNativeLoginAdoption?.bind(providerSettingsStore);
  const firstRunCatalog = options.firstRunProviderCatalog?.getCatalog.bind(options.firstRunProviderCatalog);
  if (prepareNativeLoginAdoption && applyNativeLoginAdoption && reconcileNativeLoginAdoption) {
    app.route("/api/ai", createNativeLoginAdoptionRoutes({
      runtimeOwnerId: options.runtimeOwnerId ?? null, runtimeIdentity,
      getPrincipal: getOptionalRequestPrincipal,
      enabled: async () => process.getuid?.() !== 0 && await options.firstRunProviderAdoptionEnabled?.() === true,
      invalidate: options.invalidateNativeLoginCatalog,
      ...(firstRunCatalog ? {
        readChoices: (principal, signal) => readFirstRunProviderChoices(firstRunCatalog, principal, signal),
        readNativeModels: (principal, rows, signal) => readFirstRunNativeModels(firstRunCatalog, principal, rows, signal),
      } : {}),
      store: { prepareNativeLoginAdoption, applyNativeLoginAdoption, reconcileNativeLoginAdoption },
    }));
  }
  // Registered after the public API binds (server.ts order), which clears handlers when it unbinds.
  const unregisterResumeFacts = registerResumeFactsOperation({
    homePath, ownerIds: options.runtimeOwnerIds, terminal: options.terminal ?? null, executionRoots: canonicalChatExecutionRoots,
    chats: chatRepository ? new ChatResumeFactsRepository(chatRepository.kysely) : null,
    ...(options.terminalNativeSessions ? {
      computerId: options.terminalNativeSessions.computerId, readTerminalNativeSession: options.terminalNativeSessions.read,
    } : {}),
  });
  return { close: async () => { unregisterResumeFacts(); await localImports.close(); } };
}
