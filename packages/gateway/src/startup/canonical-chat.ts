import { fileURLToPath } from "node:url";
import type { Hono } from "hono";
import { terminalTasksUnderPressure } from "@matrix-os/terminal-runtime/user-systemd-capacity";
import type { createLazyOpenClawRpc } from "../agent-config/runtime-services.js";
import type { createNativeProviderProfileGuard } from "../ai-providers/native-provider-profile-guard.js";
import type { ProviderSettingsStore } from "../ai-providers/provider-settings-store.js";
import type { AiProviderService } from "../ai-providers/service.js";
import type { createAiGenerationRecorder } from "../ai-analytics.js";
import type { createBackgroundAgentRuntime } from "../background-agent-runtime.js";
import { withChatGptPlanProviderInstance } from "../bots/chatgpt-plan-provider-instance.js";
import { createBotContinuationAdmitter } from "../bots/continuations.js";
import { createLocalIntegrationTransport, createPlatformIntegrationTransport } from "../bots/integration-client.js";
import { withMatrixAnthropicProviderInstances } from "../bots/matrix-anthropic-provider-instance.js";
import { withMatrixOpenAiProviderInstances } from "../bots/matrix-openai-provider-instance.js";
import { withBotProviderInstance } from "../bots/provider-instance.js";
import type { ChatUsageRuntime } from "../chat-usage-routes.js";
import { ChatAgentStore } from "../chat/agent-store.js";
import { withAsyncChatInput } from "../chat/async-input-adapter.js";
import type { createChatSeams } from "../chat/chat-seams.js";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import { withCanonicalIdleChat } from "../chat/idle-runtime-admission.js";
import type { CanonicalChatOrchestrator } from "../chat/orchestrator.js";
import { composePhaseCatalog } from "../chat/phase-catalog-composition.js";
import type { createPreviewDrivePlatformClient } from "../chat/preview-drive-platform-client.js";
import type { createPreviewDriveWiring } from "../chat/preview-drive-wiring.js";
import { CanonicalChatProviderRegistry } from "../chat/provider-adapter.js";
import type { ChatRepository } from "../chat/repository.js";
import type { createGatewayChatProviderCatalog } from "../chat/runtime-provider-catalog.js";
import { createCanonicalChatRuntime } from "../chat/runtime.js";
import type { createBackgroundChatProjection } from "../coding-agents/background-chat-recovery.js";
import { createChatIdleReaper } from "../coding-agents/chat-idle-reaper.js";
import { createCodexControlClient } from "../coding-agents/codex-control-client.js";
import type { CodexEventBridge } from "../coding-agents/codex-event-bridge.js";
import type { tryLoadToolOutputKey } from "../coding-agents/protected-tool-output.mjs";
import type { createCodingAgentProviderRegistry } from "../coding-agents/provider-registry.js";
import type { CodingAgentProviderAdapter, createCodingAgentThreadStore } from "../coding-agents/thread-store.js";
import type { createDiscussionOnlyChatExecutionGuard } from "../collaboration/chat-scope.js";
import type { GatewayCollaborationRuntime, loadGatewayCollaborationConfig } from "../collaboration/wiring.js";
import type { Dispatcher } from "../dispatcher.js";
import type { ExecutionAdmissionFence } from "../execution-admission-fence.js";
import type { createGmailChatRuntime } from "../google-data/runtime/chat-gmail-runtime.js";
import type { loadGoogleDataPilotConfig } from "../google-data/runtime/pilot-config.js";
import type { createNotificationPreferenceRuntime } from "../notifications/runtime.js";
import { getOptionalRequestPrincipal } from "../request-principal.js";
import type { ScopeRuntimeHost } from "../scope-runtime-host/index.js";
import {
  createGatewayChatAdapters,
  type GatewayNativeClaudeChatRuntime,
  type startGatewayClaudeNativeRecovery,
} from "../server/canonical-chat-adapters.js";
import type { createFundedAiServices } from "../server/funded-ai-services.js";
import type { startGatewayJev } from "../server/jev-startup.js";
import { createMatrixAnthropicRuntime } from "../server/matrix-anthropic-runtime.js";
import { createMatrixOpenAiRuntime } from "../server/matrix-openai-runtime.js";
import type { registerGatewayProjectDriveRoutes } from "../server/project-routes.js";
import type { executableChatDrivers } from "../server/provider-discovery-composition.js";
import type { createSharedBrowserRuntime } from "../shared-browser/runtime.js";
import type { CredentialedTerminalRuntimeClient } from "../terminal-agent/credentialed-runtime.js";
import type { WorkspaceSessionOrchestrator } from "../workspace-session-orchestrator.js";
import type { createSupervisedBrowserRuntime } from "./browser-approvals.js";
import { startBots, type BotServices } from "./bots.js";
import { startChatUsageAnalytics } from "./chat-usage.js";
import { enableOwnerSharedAi } from "./collaboration.js";
import { managedPiMcpDependencies } from "./managed-pi-tools.js";
import type { createGatewayMatrixMcpCapabilities } from "./matrix-mcp-capabilities.js";
import type { initializeOwnerDatabaseServices } from "./owner-database.js";
import type { initializePlatformIntegrations } from "./platform-integrations.js";
import { startScopeRuntimeHost } from "./scope-runtime-host.js";
import { createCompanyBotSetup } from "./slack-company.js";

type FundedAiServices = ReturnType<typeof createFundedAiServices>;
type GatewayChatProviderCatalog = ReturnType<typeof createGatewayChatProviderCatalog>;

/**
 * The values server.ts owns that this startup writes. server.ts passes accessors bound to its own `let`s: closures it
 * built earlier read them, and its shutdown resets them, so this module never keeps a copy. Each one is written at the
 * same point in the sequence as when the block lived in server.ts.
 */
export interface CanonicalChatSlots {
  scopeRuntimeHost: ScopeRuntimeHost | undefined;
  matrixAnthropicRuntime: ReturnType<typeof createMatrixAnthropicRuntime> | undefined;
  matrixOpenAiRuntime: ReturnType<typeof createMatrixOpenAiRuntime> | undefined;
  companyBotSetup: ReturnType<typeof createCompanyBotSetup>;
  chatUsageRuntime: ChatUsageRuntime | undefined;
  botServices: BotServices | undefined;
  canonicalChatProviderCatalog: GatewayChatProviderCatalog["catalog"];
  nativeClaudeChatRuntime: GatewayNativeClaudeChatRuntime | null;
  canonicalChatRuntime: Awaited<ReturnType<typeof createCanonicalChatRuntime>> | null;
  canonicalChatOrchestrator: CanonicalChatOrchestrator | null;
  nativeClaudeRecovery: Parameters<typeof startGatewayClaudeNativeRecovery>[0] | undefined;
  chatIdleReaper: ReturnType<typeof createChatIdleReaper> | null;
}

/** The rest of the gateway composition this startup reads. */
export interface CanonicalChatStartupInput {
  readonly app: Hono;
  readonly homePath: string;
  readonly port: number;
  /** server.ts's import.meta.resolve, so the routine CLI path resolves from the same module as before. */
  readonly resolveModule: (specifier: string) => string;
  /** process.env itself, read at the same points as before. */
  readonly env: NodeJS.ProcessEnv;
  readonly slackPlatform?: import("./slack-platform.js").SlackBotPlatform | null;
  /** Checked non-null by server.ts before it calls this. */
  readonly chatRepository: ChatRepository;
  readonly canonicalChatExecutionRoots: ChatExecutionRootResolver;
  readonly fundedCredentialProvider: FundedAiServices["fundedCredentialProvider"];
  readonly fundedAdmission: FundedAiServices["fundedAdmission"];
  readonly fundedAiRuntimeConfig: FundedAiServices["fundedAiRuntimeConfig"];
  readonly canonicalPhaseDiscovery: FundedAiServices["canonicalPhaseDiscovery"];
  readonly logBestEffortFailure: (context: string, err: unknown) => void;
  readonly terminalRuntimeOwnerId: string | undefined;
  readonly aiProviderService: AiProviderService;
  readonly nativeProviderProfileGuard: ReturnType<typeof createNativeProviderProfileGuard>;
  /** A getter: server.ts resets it on shutdown, and a closure handed out here reads it when called. */
  readonly gatewayCollaboration: GatewayCollaborationRuntime | null;
  readonly collaborationConfig: ReturnType<typeof loadGatewayCollaborationConfig>;
  readonly gmailChat: ReturnType<typeof createGmailChatRuntime>;
  readonly googlePilot: ReturnType<typeof loadGoogleDataPilotConfig>;
  readonly ownerDatabaseServices: Awaited<ReturnType<typeof initializeOwnerDatabaseServices>>["services"];
  readonly executionAdmissionFence: ExecutionAdmissionFence;
  readonly toolOutputKey: Awaited<ReturnType<typeof tryLoadToolOutputKey>>;
  readonly sharedBrowserRuntime: ReturnType<typeof createSharedBrowserRuntime>;
  readonly internalPlatformUrl: string | undefined;
  readonly internalPlatformToken: string | undefined;
  readonly internalHandle: string | undefined;
  readonly jevInboxRuntime: Awaited<ReturnType<typeof startGatewayJev>>["jevInboxRuntime"];
  readonly integrationRoutes: Awaited<ReturnType<typeof initializePlatformIntegrations>>["routes"];
  readonly internalIntegrationBaseUrl: string | null;
  readonly baseCanonicalChatProviderCatalog: GatewayChatProviderCatalog["catalog"];
  readonly resolveClaudeCredentialLaunch: GatewayChatProviderCatalog["resolveClaudeCredentialLaunch"];
  readonly dispatcher: Dispatcher;
  readonly openClawRpc: ReturnType<typeof createLazyOpenClawRpc>;
  readonly codingAgentProviders: CodingAgentProviderAdapter[];
  readonly codingAgentThreadStore: ReturnType<typeof createCodingAgentThreadStore> | undefined;
  readonly matrixMcpCapabilities: ReturnType<typeof createGatewayMatrixMcpCapabilities>["registry"];
  readonly previewDriveClient: ReturnType<typeof createPreviewDrivePlatformClient> | undefined;
  /** server.ts's own array: the managed bot adapter adds matrix_pi to it. */
  readonly canonicalExecutableDriverKinds: ReturnType<typeof executableChatDrivers>;
  readonly supervisedBrowserRuntime: ReturnType<typeof createSupervisedBrowserRuntime>;
  readonly providerSettingsStore: ProviderSettingsStore | undefined;
  /** 3h.1 commit drafts on the owner's native Codex default; absent when Codex is not installed. */
  readonly commitMessageDraftCodex?: NonNullable<NonNullable<Parameters<typeof createCanonicalChatRuntime>[0]["commitMessageDraft"]>["codex"]>;
  readonly chatSeams: ReturnType<typeof createChatSeams> | null;
  readonly chatDriveContext: Awaited<ReturnType<typeof registerGatewayProjectDriveRoutes>>;
  readonly canonicalChatCollaborationGuard: ReturnType<typeof createDiscussionOnlyChatExecutionGuard> | null;
  readonly recordAiGeneration: ReturnType<typeof createAiGenerationRecorder>;
  readonly previewDriveWiring: ReturnType<typeof createPreviewDriveWiring>;
  readonly backgroundChatProjection: ReturnType<typeof createBackgroundChatProjection>;
  readonly codingAgentProviderRegistry: ReturnType<typeof createCodingAgentProviderRegistry>;
  readonly codingAgentOwnerIds: ReturnType<typeof createNotificationPreferenceRuntime>["ownerIds"];
  /** A getter: server.ts resets it on shutdown. */
  readonly codingAgentWorkspaceRuntime: WorkspaceSessionOrchestrator | null;
  readonly codexEventBridge: CodexEventBridge | undefined;
  readonly terminalWorkspaceRuntime: CredentialedTerminalRuntimeClient;
  readonly backgroundAgentRuntime: ReturnType<typeof createBackgroundAgentRuntime>;
}

/**
 * Canonical Chat startup (moved out of server.ts unchanged): the scope runtime host, the Matrix AI runtimes, bot
 * services, the provider catalog, the Chat adapters and runtime, then shared AI and the owner run reconcile. See
 * specs/536-conversational-bots/plan.md#gateway-entrypoint-extraction.
 */
export async function startCanonicalChat(input: CanonicalChatStartupInput, slots: CanonicalChatSlots): Promise<void> {
  const {
    app, homePath, port, resolveModule, env, chatRepository, canonicalChatExecutionRoots, fundedCredentialProvider, fundedAdmission,
    fundedAiRuntimeConfig, canonicalPhaseDiscovery, logBestEffortFailure, terminalRuntimeOwnerId, aiProviderService,
    nativeProviderProfileGuard, collaborationConfig, gmailChat, googlePilot, ownerDatabaseServices, executionAdmissionFence,
    toolOutputKey, sharedBrowserRuntime, internalPlatformUrl, internalPlatformToken, internalHandle, jevInboxRuntime,
    integrationRoutes, internalIntegrationBaseUrl, baseCanonicalChatProviderCatalog, resolveClaudeCredentialLaunch, dispatcher,
    openClawRpc, codingAgentProviders, codingAgentThreadStore, matrixMcpCapabilities, previewDriveClient,
    canonicalExecutableDriverKinds, supervisedBrowserRuntime, providerSettingsStore, chatSeams, chatDriveContext,
    canonicalChatCollaborationGuard, recordAiGeneration, previewDriveWiring, backgroundChatProjection,
    codingAgentProviderRegistry, codingAgentOwnerIds, codexEventBridge, terminalWorkspaceRuntime, backgroundAgentRuntime,
    commitMessageDraftCodex,
  } = input;
  // The host starts before the adapters so the bot adapter can bind to it; shared AI
  // registers on it after the orchestrator exists (below).
  slots.scopeRuntimeHost = await startScopeRuntimeHost({
    homePath,
    ...(fundedCredentialProvider ? { fundedCredentialProvider } : {}),
    ...(fundedAdmission ? { fundedAdmission } : {}),
    onFailure: logBestEffortFailure,
  });
  slots.matrixAnthropicRuntime = createMatrixAnthropicRuntime({ app, homePath, ownerId: terminalRuntimeOwnerId ?? null, providerSnapshotReader: aiProviderService,
    profileGuard: nativeProviderProfileGuard, getPrincipal: getOptionalRequestPrincipal,
    supports: { rootChat: Boolean(slots.scopeRuntimeHost?.available), recipeBots: Boolean(slots.scopeRuntimeHost?.available) },
    onSourceChanged: () => slots.botServices?.cancelAnthropicInference?.(),
  });
  slots.matrixOpenAiRuntime = createMatrixOpenAiRuntime({ app, homePath, ownerId: terminalRuntimeOwnerId ?? null, providerSnapshotReader: aiProviderService,
    profileGuard: nativeProviderProfileGuard, getPrincipal: getOptionalRequestPrincipal,
    supports: { rootChat: Boolean(slots.scopeRuntimeHost?.available), recipeBots: Boolean(slots.scopeRuntimeHost?.available) },
    onSourceChanged: () => slots.botServices?.cancelOpenAiInference?.(),
  });
  const chatAgents = new ChatAgentStore({ homePath, db: chatRepository.kysely });
  await chatAgents.bootstrap();
  if (input.gatewayCollaboration && collaborationConfig?.ownerId) {
    slots.companyBotSetup = createCompanyBotSetup({
      homePath, ownerId: collaborationConfig.ownerId, repository: chatRepository,
      collaboration: input.gatewayCollaboration, providers: aiProviderService,
      getBots: () => slots.botServices, modelId: env.MATRIX_COMPANY_BOT_MODEL?.trim(),
    });
  }
  const routineCliTransport = { binPath: fileURLToPath(new URL("../bin/matrix.mjs", resolveModule("@finnaai/matrix"))),
    endpoint: `http://127.0.0.1:${port}/api/routine-cli/execute` };
  try {
    slots.chatUsageRuntime = await startChatUsageAnalytics({ db: chatRepository.kysely,
      ownerId: terminalRuntimeOwnerId ?? null, fundedConfig: fundedAiRuntimeConfig, fundedCredentialProvider });
  } catch (error: unknown) {
    console.warn("[chat-usage] startup unavailable", error instanceof Error ? error.name : "UnknownError");
  }
  slots.botServices = await startBots({
    slackPlatform: input.slackPlatform,
    mailboxMembership: input.gatewayCollaboration?.organizationPrecondition,
    gmailChat,
    ...(slots.chatUsageRuntime ? { chatAnalytics: slots.chatUsageRuntime.classifier } : {}),
    routineCliTransport,
    googlePilot, googleCopies: ownerDatabaseServices?.googleCopies, qualifiedFundedConfig: fundedAiRuntimeConfig,
    executionAdmissionFence, pendingExecutionCount: () => slots.canonicalChatOrchestrator?.pendingCount ?? 0,
    toolOutputKey, homePath, repository: chatRepository, agents: chatAgents, executionRoots: canonicalChatExecutionRoots,
    ...(sharedBrowserRuntime ? { sharedBrowser: sharedBrowserRuntime.broker } : {}),
    ...(internalPlatformUrl && internalPlatformToken && internalHandle && env.MATRIX_MACHINE_ID && env.MATRIX_RUNTIME_SLOT
      ? { routineActionPlatform: { platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle,
        machineId: env.MATRIX_MACHINE_ID, runtimeSlot: env.MATRIX_RUNTIME_SLOT } } : {}),
    runtimeOwnerId: terminalRuntimeOwnerId, computerId: internalHandle, nativeProfileGuard: nativeProviderProfileGuard,
    configuredOwnerIds: [env.MATRIX_USER_ID, env.MATRIX_CLERK_USER_ID].filter((ownerId): ownerId is string => Boolean(ownerId)),
    providers: aiProviderService,
    ...(slots.matrixOpenAiRuntime.service ? { matrixOpenAi: slots.matrixOpenAiRuntime.service } : {}),
    ...(slots.matrixAnthropicRuntime.service ? { matrixAnthropic: slots.matrixAnthropicRuntime.service } : {}),
    ...(jevInboxRuntime ? { jev: jevInboxRuntime.botWorkflow } : {}),
    managedMcp: managedPiMcpDependencies({ env, platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle,
      ownerId: env.MATRIX_USER_ID, clerkOwnerId: env.MATRIX_CLERK_USER_ID }),
    ...(slots.companyBotSetup ? { group: slots.companyBotSetup } : {}),
    ...(internalIntegrationBaseUrl && internalPlatformToken
      ? { integrations: createPlatformIntegrationTransport({ baseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken }) }
      : integrationRoutes ? { integrations: createLocalIntegrationTransport(integrationRoutes) } : {}),
    ...(slots.scopeRuntimeHost ? { host: slots.scopeRuntimeHost } : {}),
    ...(fundedCredentialProvider ? { fundedCredentialProvider } : {}),
    ...(fundedAdmission ? { fundedAdmission } : {}),
  });
  if (!slots.botServices && slots.chatUsageRuntime) {
    await slots.chatUsageRuntime.classifier.close();
    slots.chatUsageRuntime = undefined;
  }
  slots.canonicalChatProviderCatalog = composePhaseCatalog(baseCanonicalChatProviderCatalog, canonicalPhaseDiscovery.canonical, base => {
    const sourceCatalog = slots.matrixAnthropicRuntime?.service
      ? withMatrixAnthropicProviderInstances(base, aiProviderService,
        () => Boolean(slots.botServices?.managedAdapter && slots.scopeRuntimeHost?.available), terminalRuntimeOwnerId ?? null) : base;
    const apiCatalog = slots.matrixOpenAiRuntime?.service ? withMatrixOpenAiProviderInstances(sourceCatalog, aiProviderService,
      () => Boolean(slots.botServices?.managedAdapter && slots.scopeRuntimeHost?.available), terminalRuntimeOwnerId ?? null) : sourceCatalog;
    return slots.botServices?.chatgptPlanPeers
      ? withChatGptPlanProviderInstance(apiCatalog, slots.botServices.chatgptPlanPeers,
        () => Boolean(slots.botServices?.managedAdapter && slots.scopeRuntimeHost?.available)) : apiCatalog;
  });
  const chatAdapters = createGatewayChatAdapters({
    initial: { homePath, dispatcher, toolOutputKey, rpc: openClawRpc,
      ...(slots.botServices?.routineCli ? { routineCli: { runtime: slots.botServices.routineCli, ...routineCliTransport } } : {}),
      ...(jevInboxRuntime ? { jev: jevInboxRuntime.launch } : {}),
      ...(sharedBrowserRuntime ? { sharedBrowser: sharedBrowserRuntime.broker } : {}), gatewayPort: port },
    providers: codingAgentProviders, threads: codingAgentThreadStore,
    claude: { resolveCredentialLaunch: resolveClaudeCredentialLaunch, matrixMcpCapabilityIssuer: matrixMcpCapabilities, gmailChatRoutes: gmailChat.routes, gmailChatContinuation: gmailChat,
      ...(previewDriveClient ? { previewDriveClient } : {}) },
    ...(internalPlatformUrl && internalPlatformToken && internalHandle
      ? { customMcpApproval: { platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle } } : {}),
    botAdapter: slots.botServices?.adapter, managedBotAdapter: slots.botServices?.managedAdapter,
  });
  slots.nativeClaudeChatRuntime = chatAdapters.nativeClaude;
  if (slots.botServices?.managedAdapter) canonicalExecutableDriverKinds.push("matrix_pi");
  slots.canonicalChatRuntime = await createCanonicalChatRuntime({
    homePath, browserApprovals: supervisedBrowserRuntime?.control, routineActions: slots.botServices?.routineCli,
    beforeRoutineCreationAdmission: slots.botServices?.beforeRoutineCreationAdmission, harnessSettings: providerSettingsStore,
    commitMessageDraft: { providers: aiProviderService, fundedCredentialProvider, ...(fundedAdmission ? { fundedAdmission } : {}),
      claude: { resolveCredentialLaunch: resolveClaudeCredentialLaunch }, ...(commitMessageDraftCodex ? { codex: commitMessageDraftCodex } : {}) },
    executionAdmissionFence, ...(chatSeams ? { ephemeralContext: chatSeams.ephemeralContext } : {}),
    ...(chatDriveContext.service ? {drives:chatDriveContext.service} : {}),
    assertChatReferenceAllowed: chatDriveContext.assertChatReferenceAllowed,
    repository: chatRepository,
    catalog: slots.botServices?.adapter ? withBotProviderInstance(slots.canonicalChatProviderCatalog) : slots.canonicalChatProviderCatalog,
    agents: chatAgents,
    ...(slots.botServices ? { botChats: slots.botServices.botChats } : {}),
    adapters: new CanonicalChatProviderRegistry(chatAdapters.adapters.map(adapter => withAsyncChatInput(adapter))),
    executionRoots: canonicalChatExecutionRoots,
    ...(canonicalChatCollaborationGuard ? { collaborationGuard: canonicalChatCollaborationGuard } : {}),
    ...(input.gatewayCollaboration ? {
      onSharedEvent: (scopeId: string) => input.gatewayCollaboration!.eventRegistry.broadcastScope(scopeId),
    } : {}),
    onAiGeneration: recordAiGeneration,
    ...(previewDriveWiring.beforeDispatch ? { beforePreviewDispatch: previewDriveWiring.beforeDispatch } : {}),
    ...(env.MATRIX_PREVIEW_RUNTIME !== "true" && slots.botServices?.routineCli
      ? { beforeRoutineFullAccessDispatch: slots.botServices.routineCli.beforeRoutineFullAccessDispatch } : {}),
    ...(jevInboxRuntime ? { admitJevWorkflow: (owner, agent) => jevInboxRuntime.admit(owner.ownerId, agent) } : {}),
  });
  slots.botServices?.routineCli?.bindCanonical(slots.canonicalChatRuntime.orchestrator);
  slots.canonicalChatOrchestrator = slots.canonicalChatRuntime.orchestrator;
  slots.nativeClaudeChatRuntime?.bind(() => slots.canonicalChatOrchestrator);
  slots.botServices?.startConnectionReconciler(createBotContinuationAdmitter({ repository: chatRepository, orchestrator: slots.canonicalChatOrchestrator }, "approval"));
  await slots.botServices?.routines?.start({repository:chatRepository,orchestrator:slots.canonicalChatOrchestrator});
  backgroundChatProjection.setReconciler(ownerId => slots.canonicalChatOrchestrator?.reconcileActiveRuns({ type: "personal", ownerId }) ?? Promise.resolve());
  // Shared AI marks runs the previous process lost (gateway_restart) before the
  // owner reconcile loop below finishes them; the reverse order loses attribution.
  // S07: this layer has no execution-root resolver, so no `sandboxManifests` source is passed
  // and shared AI reports no eligibility instead of offering runs that would fail at launch.
  // S09 supplies the resolver; a shared run never falls back to an unsandboxed profile.
  await enableOwnerSharedAi({
    gatewayCollaboration: input.gatewayCollaboration,
    input: {
      ...(slots.scopeRuntimeHost ? { host: slots.scopeRuntimeHost } : {}),
      orchestrator: slots.canonicalChatOrchestrator,
      homePath,
      providerCatalog: slots.canonicalChatProviderCatalog,
      codingProviders: codingAgentProviderRegistry,
      ...(slots.companyBotSetup ? { matrixBot: slots.companyBotSetup.matrixBot } : {}),
      // S09: the canonical resolver is the S07 sandbox manifest source; without it
      // shared AI reports no eligibility instead of launching unmounted runs.
      ...(canonicalChatExecutionRoots ? { executionRoots: canonicalChatExecutionRoots } : {}),
      ...(fundedCredentialProvider ? { fundedCredentialProvider } : {}),
      ...(fundedAdmission ? { fundedAdmission } : {}),
    },
  });
  for (const ownerId of new Set(codingAgentOwnerIds)) {
    await slots.canonicalChatOrchestrator.reconcileActiveRuns({ type: "personal", ownerId });
  }
  if (slots.nativeClaudeChatRuntime) {
    const collaborationGuard = canonicalChatCollaborationGuard;
    slots.nativeClaudeRecovery = {
      runtime: slots.nativeClaudeChatRuntime, configuredOwnerIds: codingAgentOwnerIds,
      repository: chatRepository, credentialKey: toolOutputKey,
      catalog: slots.canonicalChatProviderCatalog, executionRoots: canonicalChatExecutionRoots,
      assertPersonalExecutionAllowed: collaborationGuard
        ? (owner, chatId) => collaborationGuard.assertPersonalExecutionAllowed(owner, chatId) : undefined,
    };
  }
  if (codingAgentThreadStore && input.codingAgentWorkspaceRuntime && codexEventBridge) {
    const repository = chatRepository;
    const bridge = codexEventBridge;
    const uid = process.getuid?.();
    slots.chatIdleReaper = createChatIdleReaper({
      sessions: input.codingAgentWorkspaceRuntime,
      terminalRuntime: terminalWorkspaceRuntime,
      backgroundRuntime: backgroundAgentRuntime,
      threads: codingAgentThreadStore,
      control: createCodexControlClient({ homePath }),
      admitCanonical: (identity, reclaim) => withCanonicalIdleChat(repository.kysely, identity, reclaim),
      unwatch: (sessionId) => bridge.unwatch(sessionId),
      underPressure: () => terminalTasksUnderPressure(
        `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/matrix.slice/matrix-terminal.slice`,
      ),
    });
  }
}
