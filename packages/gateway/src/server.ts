import { countKernelMcpTools } from "@matrix-os/kernel";
import { createMcpBuiltinPreferences, createMcpBuiltinSettingsRoutes } from "./mcp-builtin-settings.js";
import { withCapabilityLookupTimeout } from "./server/capability-lookup-timeout.js";
import { readConnectedCapabilityIds } from "./server/integration-capability-reader.js";
import { createTerminalLaunchRuntime } from "./terminal/launch-runtime.js";
import { fileURLToPath } from "node:url";
import { createMatrixOpenAiRuntime } from "./server/matrix-openai-runtime.js";
import { withMatrixOpenAiProviderInstances } from "./bots/matrix-openai-provider-instance.js";
import { loadGoogleDataPilotConfig } from './google-data/runtime/pilot-config.js';
import { createSupervisedBrowserRuntime } from "./startup/browser-approvals.js";
import { createRuntimeProviderSettings, executableChatDrivers } from "./server/provider-discovery-composition.js";
import { composePhaseCatalog } from "./chat/phase-catalog-composition.js";
import { codexNativeEnvironment } from "./ai-providers/codex-native-environment.js";
import { createNativeCodexRuntime } from "./server/native-codex-runtime.js";
import { createCodexExecutionIdleProof } from "./coding-agents/codex-execution-observation.js";
import { registerAppIntegrationCapabilities, registerAppAiCapabilities, createAppAiSubscriptionObservation, closeAppAiCapabilities } from "./server/app-capabilities.js";
import { withMatrixAnthropicProviderInstances } from "./bots/matrix-anthropic-provider-instance.js";
import { createMatrixAnthropicRuntime } from "./server/matrix-anthropic-runtime.js";
import { withChatGptPlanProviderInstance } from "./bots/chatgpt-plan-provider-instance.js";
import { createNativeProviderWorkflowRuntime } from "./server/native-provider-workflow-runtime.js";
import { buildAgentRuntimeEnvironment as buildSettingsAccountEnvironment } from "./agent-launcher.js";
import { createNativeProviderProfileGuard } from "./ai-providers/native-provider-profile-guard.js";
import { createOwnerAnthropicKeyPreflight } from "./ai-providers/owner-key-preflight.js";
import { serve } from "@hono/node-server";
import { configureEdgeRequestDeadlines } from "@matrix-os/contracts/http-request-deadlines";
import { createNodeWebSocket } from "@hono/node-ws";
import {
  backupModule,
  checkModuleHealth,
  createHeartbeat,
  createMemoryStore,
  createWatchdog,
  DEFAULT_APPROVAL_POLICY,
  restoreModule,
  type ApprovalPolicy,
  type Heartbeat,
  type Watchdog,
} from "@matrix-os/kernel";
import { installPostHogHonoErrorTracking, resolveOwnerTelemetryDistinctId } from "@matrix-os/observability";
import { terminalTasksUnderPressure } from "@matrix-os/terminal-runtime/user-systemd-capacity";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { existsSync, readFileSync } from "node:fs";
import { appendFile as appendFileAsync } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createAgentLauncher } from "./agent-launcher.js";
import { createJevGmailAccountLookup } from "./chat/jev-recipe-authority.js";
import { createAgentSandbox } from "./agent-sandbox.js";
import { createAgentSessionManager } from "./agent-session-manager.js";
import { createAiGenerationRecorder } from "./ai-analytics.js";
import { registerGatewayAccessMiddleware } from "./server/access-middleware.js";
import { createGatewayAllowedOriginController } from "./server/browser-setup-origin.js";
import type { AppRegistry } from "./app-db-registry.js";
import type { AppDb } from "./app-db.js";
import { listApps } from "./apps.js";
import { registerBrowserOriginGates } from "./server/websocket-origin-gate.js";
import { createBackgroundAgentRuntime } from "./background-agent-runtime.js";
import { withAsyncChatInput } from "./chat/async-input-adapter.js";
import { createGatewayChatAdapters, startGatewayClaudeNativeRecovery, type GatewayNativeClaudeChatRuntime } from "./server/canonical-chat-adapters.js";
import { managedPiMcpDependencies } from "./startup/managed-pi-tools.js";
import type { ChatExecutionRootResolver } from "./chat/execution-root.js";
import type { createGatewayChatEventStream } from "./chat/gateway-event-stream.js";
import { createSharedBrowserRuntime } from "./shared-browser/runtime.js";
import { browserRunLedger } from "./shared-browser/run-ledger.js";
import { createBrowserViewWiring } from "./browser-runs/view-wiring.js";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import { withCanonicalIdleChat } from "./chat/idle-runtime-admission.js";
import { createGatewayMatrixMcpCapabilities } from "./startup/matrix-mcp-capabilities.js";
import { createPreviewDrivePlatformClient } from "./chat/preview-drive-platform-client.js";
import { createPreviewDriveWiring } from "./chat/preview-drive-wiring.js";
import { CanonicalChatOrchestrator } from "./chat/orchestrator.js";
import { createOwnerToolOutputProjection } from "./chat/owner-tool-output.js";
import { registerWorkspaceLifecycle } from "./server/workspace-lifecycle.js";
import { registerProjectTaskRoutes } from "./server/project-task-routes.js";
import {
  CanonicalChatProviderRegistry,
  type CanonicalChatProviderAdapter,
} from "./chat/provider-adapter.js";
import { closeCanonicalChatEventLifecycle } from "./chat/routes.js";
import { createGatewayChatProviderCatalog } from "./chat/runtime-provider-catalog.js";
import { createCanonicalChatRuntime } from "./chat/runtime.js";
import { createChatSeams } from "./chat/chat-seams.js";
import { createBackgroundChatProjection, restoreBackgroundChatThread } from "./coding-agents/background-chat-recovery.js";
import {
  createChatIdleReaper,
  isWorkspaceSessionRuntimeAlive,
} from "./coding-agents/chat-idle-reaper.js";
import { createCodexControlClient } from "./coding-agents/codex-control-client.js";
import { createCodexEventBridge, type CodexEventBridge } from "./coding-agents/codex-event-bridge.js";
import { createCodingAgentFileStore } from "./coding-agents/file-read.js";
import { createCodingHarnessCredentialResolver } from "./coding-agents/harness-credentials.js";
import { createNotificationPreferenceRuntime } from "./notifications/runtime.js";
import { createNotificationPresenceRuntime } from "./notifications/presence-runtime.js";
import { createCodingAgentPreviewSummaryStore } from "./coding-agents/preview-summary.js";
import { createOwnerCodingAgentProjectSummaryStore } from "./coding-agents/project-summary.js";
import { createOwnerCodingAgentProjectWorkspaceStore } from "./coding-agents/project-workspace.js";
import { tryLoadToolOutputKey } from "./coding-agents/protected-tool-output.mjs";
import { cleanupStaleIsolatedProviderProcesses } from "./coding-agents/provider-process-isolation.js";
import { createCodingAgentProviderRegistry } from "./coding-agents/provider-registry.js";
import { createCodingAgentRuntimeSummaryService } from "./coding-agents/runtime-summary.js";
import { createCodexHarnessAdmission } from "./coding-agents/codex-harness-admission.js";
import { createCodingAgentSessionStopReconciler } from "./coding-agents/session-stop-reconciler.js";
import { createCodingAgentSourceControlStore } from "./coding-agents/source-control.js";
import { createCodingAgentThreadRelationValidator } from "./coding-agents/thread-relations.js";
import { createCodingAgentThreadStore, createFakeCodingAgentProvider, type CodingAgentProviderAdapter } from "./coding-agents/thread-store.js";
import { createCodingAgentThreadStream } from "./coding-agents/thread-stream.js";
import { createCodingAgentTurnLifecycle } from "./coding-agents/turn-lifecycle.js";
import { resolveWorkspaceProviderRuntime } from "./coding-agents/workspace-provider-config.js";
import { createWorkspaceCodingAgentProviderSet } from "./coding-agents/workspace-provider.js";
import type { createDiscussionOnlyChatExecutionGuard } from "./collaboration/chat-scope.js";
import {
  describeGatewayCollaborationConfiguration,
  loadGatewayCollaborationConfig,
  type GatewayCollaborationConfigurationFailure,
  type GatewayCollaborationRuntime,
} from "./collaboration/wiring.js";
import { createConversationContextResolver } from "./conversation-context.js";
import { createConversationLifecycle } from "./conversation-lifecycle.js";
import { createConversationMutationLock } from "./conversation-mutation-lock.js";
import {
  drainReconnectableAbortEntries,
  type ReconnectableAbortEntry,
} from "./conversation-reconnect-aborts.js";
import { ConversationRunRegistry } from "./conversation-run-registry.js";
import { saveSummary, summarizeConversation } from "./conversation-summary.js";
import { createConversationStore, type ConversationStore } from "./conversations.js";
import { startGatewayCron } from "./startup/cron.js";
import { createDispatcher, type Dispatcher } from "./dispatcher.js";
import { bindFleetAccounts } from "./ai-accounts/fleet-inventory.js";
import { bindFleetCredit, createFundedAiServices } from "./server/funded-ai-services.js";
import { createFundedAiRouteReadinessClient } from "./funded-ai-route-readiness-client.js";
import { createFundedAiReadinessReader } from "./funded-ai-readiness.js";
import { initializeJevRuntime } from "./jev/runtime.js";
import { createJevRoutes } from "./jev/routes.js";
import { createProductionJevInboxRuntime } from "./jev/inbox-production.js";
import { createJevService } from "./jev/service.js";
import { createHeartbeatRunner, readHeartbeatConfig, type HeartbeatRunner } from "./heartbeat/runner.js";
import { createInteractionLogger, type InteractionLogger } from "./logger.js";
import type { ReadinessResponse } from "./onboarding/activation-contracts.js";
import { createCodingAgentFilePreviewWiring } from "./coding-agents/file-preview-wiring.js";
import { createAdminControlRoutes } from "./onboarding/admin-control-routes.js";
import { createAdminControlService } from "./onboarding/admin-control-service.js";
import { createAgentActionAuditService } from "./onboarding/agent-action-audit.js";
import { resolveAgentCredentialProbe } from "./onboarding/agent-credential-probe.js";
import { createAgentCredentialRoutes } from "./onboarding/agent-credential-routes.js";
import { createAgentCredentialStatusService } from "./onboarding/agent-credential-status.js";
import type { CodingSetupStatus } from "./onboarding/coding-setup.js";
import { createDraftActionReadinessService } from "./onboarding/draft-action-readiness.js";
import { createDraftActionRoutes } from "./onboarding/draft-action-routes.js";
import type { GeminiLiveConnection } from "./onboarding/gemini-live.js";
import { createIntegrationCapabilityService } from "./onboarding/integration-capabilities.js";
import { createIntegrationCapabilityRoutes } from "./onboarding/integration-capability-routes.js";
import { ReadinessStatusCache } from "./onboarding/readiness-cache.js";
import { InMemoryReadinessRepository } from "./onboarding/readiness-repository.js";
import { createReadinessRoutes } from "./onboarding/readiness-routes.js";
import { createReadinessService } from "./onboarding/readiness-service.js";
import { createToolPackRoutes } from "./onboarding/tool-pack-routes.js";
import { createHostToolPackInstaller, createToolPackService, InMemoryToolPackRepository } from "./onboarding/tool-packs.js";
import { createPreviewManager } from "./preview-manager.js";
import { createProjectManager } from "./project-manager.js";
import { registerGithubDeveloperSetup } from "./github-developer-setup.js";
import { createProvisioner } from "./provisioner.js";
import { getOptionalRequestPrincipal, requireRequestPrincipal } from "./request-principal.js";
import { createCodexNativeKeyReadinessReader } from "./ai-providers/codex-native-key-readiness.js";
import { createReviewStore } from "./review-store.js";
import {
  createProviderLoginTerminalRegistry,
  createSessionRuntimeBridge,
} from "./session-runtime-bridge.js";
import { createGatewaySpeechRuntime } from "./speech/gateway-runtime.js";
import { initializeOwnerDatabaseServices } from "./startup/owner-database.js";
import { enableOwnerSharedAi } from "./startup/collaboration.js";
import type { ScopeRuntimeHost } from "./scope-runtime-host/index.js";
import { startScopeRuntimeHost } from "./startup/scope-runtime-host.js";
import { startBots, type BotServices } from "./startup/bots.js";
import { createCompanyBotSetup } from "./startup/slack-company.js";
import { startOwnerSlack } from "./startup/slack-owner.js";
import { startChatUsageAnalytics } from "./startup/chat-usage.js";
import type { ChatUsageRuntime } from "./chat-usage-routes.js";
import { withBotProviderInstance } from "./bots/provider-instance.js";
import { createLocalIntegrationTransport, createPlatformIntegrationTransport } from "./bots/integration-client.js";
import { createBotContinuationAdmitter } from "./bots/continuations.js";
import { ChatAgentStore } from "./chat/agent-store.js";
import { initializePlatformIntegrations } from "./startup/platform-integrations.js";
import { createRuntimeDataImportRoutes } from "./startup/data-imports.js";
import { createRuntimeDesktopPairingRoutes } from "./desktop-pairing/routes.js";
import { getVersion } from "./system-info.js";
import { createTaskManager } from "./task-manager.js";
import { createTerminalLiveOwnership } from "./terminal-live-ownership.js";
import { createWatcher, type Watcher } from "./watcher.js";
import { createWorkspaceEventPublisher } from "./workspace-event-publisher.js";
import { createWorkspaceEventStore } from "./workspace-events.js";
import {
  createWorkspaceSessionOrchestrator,
  type WorkspaceSessionOrchestrator,
} from "./workspace-session-orchestrator.js";
import { createWorktreeManager } from "./worktree-manager.js";

import { type Kysely } from "kysely";
import { createLazyProviderSnapshotReader } from "./collaboration/lazy-provider-snapshot-reader.js";
import {
  createHermesDashboardClient,
  validateHermesDashboardUrl,
} from "./agent-config/hermes-client.js";
import {
  createAgentRuntimeServices,
  createLazyOpenClawRpc,
} from "./agent-config/runtime-services.js";
import { createGenericHarnessModelCatalogReader } from "./ai-providers/generic-harness-model-catalog.js";
import { createDefaultProviderCliAccountLifecycleCoordinator } from "./ai-providers/provider-cli-account-lifecycle.js";
import { createProviderDriverInventoryReader } from "./ai-providers/provider-driver-inventory.js";
import {
  createProviderGenericHarnessCoordinator,
  reconcileProviderRuntimeAtStartup,
} from "./ai-providers/provider-generic-harness-coordinator.js";
import type { CanonicalProviderSnapshotReader } from "./ai-providers/provider-settings-coordinators.js";
import type { ProviderSettingsStore } from "./ai-providers/provider-settings-store.js";
import { registerSettingsGatewayTiming } from "./ai-providers/settings-timing.js";
import { createProviderTerminalLoginCoordinator } from "./ai-providers/provider-terminal-login-coordinator.js";
import { createProviderTerminalLoginHandoff } from "./ai-providers/provider-terminal-login-handoff.js";
import { AiProviderService } from "./ai-providers/service.js";
import type { KvStore } from "./app-db-kv.js";
import type { QueryEngine } from "./app-db-query.js";
import { isSafeName, normalizeAppStorageSlug } from "./app-db-types.js";
import type { CanvasRepository } from "./canvas/repository.js";
import type { CanvasService } from "./canvas/service.js";
import { CanvasSubscriptionHub } from "./canvas/subscriptions.js";
import { createIntegrationBridgeRoutes } from "./integrations/bridge-routes.js";
import { proxyIntegrationRequest } from "./integrations/platform-proxy.js";
import { createGmailChatRuntime } from "./google-data/runtime/chat-gmail-runtime.js";
import { createChatGmailContextInspector } from "./google-data/runtime/chat-context-inspector.js";
import type { PlatformDb } from "./platform-db.js";
import {
  createHookRunner,
  createPluginRegistry,
  type HookRunner,
  type LoadedPlugin,
  type PluginRegistry,
} from "./plugins/index.js";
import { createHermesRoutes } from "./routes/hermes.js";
import { createSettingsRoutes } from "./routes/settings.js";
import { startGatewayPlugins } from "./server/plugin-startup.js";
import { createOwnerUsageSources, registerSettingsRoutes } from "./server/settings-routes.js";
import { createGatewayHomeMirrorLifecycle } from "./sync/home-mirror-lifecycle.js";
import { initializeSyncInfrastructure } from "./sync/infrastructure.js";

import type { WSContext } from "hono/ws";
import {
  createChatAttachmentCleanupLifecycle,
} from "./chat/attachment-cleanup.js";
import type { ChatRepository } from "./chat/repository.js";
import { createForwardTunnelHub } from "./forward-ws.js";
import type { MessagingKyselyRepository } from "./messages/repository.js";
import { wsConnectionsActive } from "./metrics.js";
import { createTrustedOsViewAgentTools } from "./os-view-state/trusted-agent-tools.js";
import type { OsViewStateRepository } from "./os-view-state/repository.js";
import { registerBridgeDataRoutes } from "./server/bridge-routes.js";
import { registerAppOs } from "./server/app-os-routes.js";
import { registerPublicApi } from "./public-api/register.js";
import { createGatewayHostFeatureGate } from "./public-api/feature-gate.js";
import { createAppOsGrantStore } from "./app-os/grant-store.js";
import { isAppManifestPath } from "./app-os/installations.js";
import { registerCanvasGatewayRoutes } from "./server/canvas-gateway-routes.js";
import { registerCodingAgentThreadWebSocketRoutes } from "./server/coding-agent-thread-ws-routes.js";
import { registerCollaborationChatRoutes } from "./server/collaboration-chat-routes.js";
import { registerConversationHistoryRoutes } from "./server/conversation-history-routes.js";
import { registerDeferredRuntimeRoutes } from "./server/deferred-runtime-routes.js";
import { createPrivateNetworkRuntime } from "./server/private-network-runtime.js";
import { isBrowserRuntimeEnabled } from "./browser-lab/setup.js";
import { registerGatewayCodingAgentRoutes, registerGatewayProjectDriveRoutes, registerGatewayProjectFileRoutes } from "./server/project-routes.js";
import { registerHomeUtilityRoutes } from "./server/home-utility-routes.js";
import { registerMainWebSocketRoutes } from "./server/main-ws-routes.js";
import { registerMessageLayoutRoutes } from "./server/message-layout-routes.js";
import { registerGatewayMessagingRoutes, registerGatewaySyncAndSocialRoutes } from "./server/owner-data-routes.js";
import { registerOperationalRoutes } from "./server/operational-routes.js";
import { registerShellTerminalRoutes } from "./server/shell-terminal-routes.js";
import { registerSystemOperatorRoutes } from "./server/system-operator-routes.js";
import { registerLifecycleRoutes } from "./server/lifecycle-routes.js";
import { createLifecycleReadGuard, gatewayLifecycleSources, readLifecycleStatus } from "./lifecycle/status.js";
import { createPlatformSpeechHostConfigRoutes } from "./speech/host-activation.js";
import { createPlatformFundedAiHostConfigRoutes } from "./funded-host-activation.js";
import { createExecutionAdmissionFence } from "./execution-admission-fence.js";
import { createManagedFeatureRestartCoordinator } from "./managed-feature-restart.js";
import { registerTerminalSockets } from "./server/terminal-sockets.js";
import { createLocalTerminalAgentToken, type LocalTerminalAgentToken } from "./terminal-agent/local-token.js";
import { createTerminalTabCredentials } from "./terminal-agent/tab-credential.js";
import { CredentialedTerminalRuntimeClient } from "./terminal-agent/credentialed-runtime.js";
import { createTerminalAgentServices, type TerminalAgentServices } from "./terminal-agent/services.js";
import { createHerdrSessionsFromEnv } from "./herdr/register.js";
import { createTerminalWorkspaceProjectAdmission } from "./shell/workspace-routes.js";
import type { GatewayConfig, ServerMessage } from "./server/types.js";
import { registerVoiceWebSocketRoutes } from "./server/voice-ws-routes.js";
import {
  createShellRoutes,
  ShellPreferencesStore,
  TerminalWindowLayoutStore,
} from "./shell/index.js";
import { startTerminalPasteAssetCleanup } from "./shell/paste-asset-cleanup-runtime.js";
import { initializeGatewayChannels } from "./startup/channels.js";
import { createGatewayOfficeDocuments } from "./office/gateway-wiring.js";
import { startStudioV2 } from "./server/studio-v2-startup.js";

export {
  buildAllowedOrigins,
  createAllowedOriginController,
} from "./allowed-origins.js";
export type { GatewayConfig, ServerMessage } from "./server/types.js";
export { resetVolatilePtySessionList } from "./server/volatile-pty-session-list.js";

const MAX_MAIN_WS_CLIENTS = 100;

export async function createGateway(config: GatewayConfig) {
  const { homePath: rawHomePath, port = 4000, syncReport } = config;
  const homePath = resolve(rawHomePath);
  const { fundedAiRuntimeConfig, canonicalPhaseDiscovery, fundedCredentialProvider, fundedAdmission, fundedAiFundingSummaryReader } =
    createFundedAiServices(process.env);
  const speechRuntime = createGatewaySpeechRuntime({
    env: process.env,
    getPrincipal: (c) => requireRequestPrincipal(c),
  });
  const runningVersion = getVersion(
    config.runningVersion ? { version: config.runningVersion } : undefined,
  );
  let syncReportSent = false;
  const allowedOriginController = createGatewayAllowedOriginController(process.env);

  const app = new Hono();
  registerSettingsGatewayTiming(app);
  const { registry: matrixMcpCapabilities, issueCoreMcpRunCapability, issueOpenCodeCoreMcpRunCapability } =
    createGatewayMatrixMcpCapabilities(process.env);
  const posthogErrorTracker = installPostHogHonoErrorTracking(app, {
    service: "matrix-gateway",
  });
  const nodeWebSocket = createNodeWebSocket({ app });
  const { injectWebSocket, upgradeWebSocket } = nodeWebSocket;

  const terminalTabCredentials = createTerminalTabCredentials();
  const terminalWorkspaceRuntime = new CredentialedTerminalRuntimeClient({
    socketPath: process.env.MATRIX_TERMINAL_RUNTIME_SOCKET ?? "/run/matrix/terminal-runtime.sock",
    credentials: terminalTabCredentials,
  });
  const terminalLiveOwnership = createTerminalLiveOwnership();
  // Assigned once collaboration is known (project fences); a startup failure before
  // then must still be able to run shutdown.
  let terminalAgentServices: TerminalAgentServices | null = null;
  const herdrSessions = createHerdrSessionsFromEnv(process.env); // Owner's herdr-core (spec 2701); null unless MATRIX_HERDR=on.
  let herdrViewers: ReturnType<typeof registerTerminalSockets> | null = null;
  // Lets `matrix shell …` inside this machine's terminals call the gateway (spec 2692).
  let localTerminalAgentToken: LocalTerminalAgentToken | null = null;
  const providerLoginTerminalRegistry = createProviderLoginTerminalRegistry(terminalWorkspaceRuntime);
  const nativeProviderProfileGuard = createNativeProviderProfileGuard({ homePath, registry: providerLoginTerminalRegistry });
  const workspaceSessionRuntimeBridge = createSessionRuntimeBridge();
  const shellPreferencesStore = new ShellPreferencesStore({ homePath });
  const terminalWindowLayoutStore = new TerminalWindowLayoutStore({ homePath, listCanonicalWorkspaces: () => terminalWorkspaceRuntime.listWorkspaces() });
  const forwardTunnelHub = createForwardTunnelHub();
  // One distinct id for every gateway telemetry event so all events on a
  // dev gateway without owner env vars land under the same person.
  const ownerTelemetryDistinctId = resolveOwnerTelemetryDistinctId() ?? "matrix-gateway";
  const captureTerminalEvent = (
    event: string,
    properties: Record<string, string | number | boolean | undefined> = {},
  ) => {
    void posthogErrorTracker.captureEvent("gateway_terminal_ws", {
      distinctId: ownerTelemetryDistinctId,
      properties: {
        source: "gateway-terminal-ws",
        event,
        ...properties,
      },
    });
  };
  const captureGatewayProductEvent = (
    event: string,
    properties: Record<string, string | number | boolean | undefined> = {},
  ) => {
    void posthogErrorTracker.captureEvent("gateway_product", {
      distinctId: ownerTelemetryDistinctId,
      properties: {
        source: "gateway",
        event,
        ...properties,
      },
    });
  };
  // PostHog LLM analytics: one $ai_generation per completed AI run.
  // Reuses the tracker above (already flushed per-capture and shut down on
  // gateway close), so no separate PostHog client or shutdown path is needed.
  const recordAiGeneration = createAiGenerationRecorder({
    capture: (event, options) => posthogErrorTracker.captureEvent(event, options),
  });
  const watcher: Watcher = createWatcher(homePath);
  const conversationMutationLock = createConversationMutationLock({ maxKeys: 64 });
  const conversations: ConversationStore = createConversationStore(homePath, {
    mutationLock: conversationMutationLock,
  });
  const conversationRuns = new ConversationRunRegistry();
  const conversationLifecycle = createConversationLifecycle({
    mutationLock: conversationMutationLock,
    conversations,
    conversationRuns,
  });
  const reconnectableAbortControllers = new Map<string, ReconnectableAbortEntry>();
  const clients = new Set<WSContext>();
  const clientOwnerIds = new WeakMap<WSContext, string>();
  const readinessRepository = new InMemoryReadinessRepository();
  const toolPackRepository = new InMemoryToolPackRepository();
  const readinessCache = new ReadinessStatusCache<ReadinessResponse>({ maxEntries: 512, ttlMs: 10_000 });
  const internalPlatformUrl = process.env.PLATFORM_INTERNAL_URL;
  const internalPlatformToken = process.env.UPGRADE_TOKEN;
  const internalHandle = process.env.MATRIX_HANDLE;
  // Shared native Gmail gate for chat harnesses; bound when the Google broker runtime starts.
  const gmailChat = createGmailChatRuntime();
  const previewDriveClient = process.env.MATRIX_PREVIEW_RUNTIME === "true"
    && internalPlatformUrl && internalPlatformToken && internalHandle
    ? createPreviewDrivePlatformClient({ platformUrl: internalPlatformUrl,
      machineToken: internalPlatformToken, handle: internalHandle }) : undefined;
  const previewDriveWiring = createPreviewDriveWiring({
    previewRuntime: process.env.MATRIX_PREVIEW_RUNTIME === "true",
    registry: matrixMcpCapabilities, ...(previewDriveClient ? { client: previewDriveClient } : {}),
  });
  let platformDb: PlatformDb | null = null;
  const workspaceProviderRuntime = resolveWorkspaceProviderRuntime(process.env);
  const codingAgentWorkspaceAgents = workspaceProviderRuntime.agents;
  const codexExecutable = workspaceProviderRuntime.codexExecutable;
  const agentCredentialLauncher = createAgentLauncher({
    cwd: homePath,
    runtimeHome: homePath,
    codexExecutable,
  });
  let internalIntegrationBaseUrl: string | null = null;
  const getConnectedCapabilityIds = (ownerId: string) => readConnectedCapabilityIds(ownerId, {
    platformDb, internalIntegrationBaseUrl, internalPlatformToken,
  });
  const agentCredentialService = createAgentCredentialStatusService({
    onChange: (ownerId) => readinessCache.delete(ownerId),
    probeAgent: async (_ownerId, agent) => {
      const detected = await agentCredentialLauncher.detectAgentCredentials();
      const status = detected.agents.find((candidate) => candidate.id === agent);
      return resolveAgentCredentialProbe(homePath, agent, status);
    },
  });
  let codingAgentThreadStore: ReturnType<typeof createCodingAgentThreadStore> | undefined;
  let chatRepository: ChatRepository | null = null;
  let codexEventBridge: CodexEventBridge | undefined;
  let codingAgentWorkspaceRuntime: WorkspaceSessionOrchestrator | null = null;
  let codingAgentApprovalsEnabled = false;
  const codingAgentSessionStopReconciler = createCodingAgentSessionStopReconciler();
  const workspaceEventStore = createWorkspaceEventStore({ homePath });
  const reviewStore = createReviewStore({ homePath });
  const notificationPreferenceRuntime = createNotificationPreferenceRuntime({ homePath, env: process.env, reviewStore });
  const { reviews: codingAgentReviewSummaryStore, ownerIds: codingAgentOwnerIds, legacy: codingAgentNotificationPreferenceStore } = notificationPreferenceRuntime;
  // A terminal runtime belongs to exactly one VPS owner. MATRIX_USER_ID is
  // canonical when present; MATRIX_CLERK_USER_ID supports VPS-native hosts
  // provisioned before the canonical variable was added.
  const terminalRuntimeOwnerId = process.env.MATRIX_USER_ID ?? process.env.MATRIX_CLERK_USER_ID;
  const googlePilot = loadGoogleDataPilotConfig(process.env, terminalRuntimeOwnerId);
  const supervisedBrowserRuntime = createSupervisedBrowserRuntime({ env: process.env, ownerId: terminalRuntimeOwnerId, clerkOwnerId: process.env.MATRIX_CLERK_USER_ID });
  let browserRunLifecycle: ReturnType<typeof registerPublicApi>["browserRunLifecycle"] | undefined; // bound once the public API is registered below
  const sharedBrowserRuntime = createSharedBrowserRuntime({ homePath, authorizeAction: supervisedBrowserRuntime?.control.authorizeAction,
    runLedger: browserRunLedger(async () => (await browserRunLifecycle?.()) ?? null, { id: studioComputerIdForSlot(process.env.MATRIX_RUNTIME_SLOT || "primary"), name: "Main computer" }),
    supervisedRunExpiresAt: process.env.MATRIX_SUPERVISED_BROWSER_DEV_SCOPE === undefined
      ? undefined : supervisedBrowserRuntime?.supervisedRunExpiresAt ?? (() => 0),
    enabled: isBrowserRuntimeEnabled(process.env), ownerId: terminalRuntimeOwnerId,
    clerkOwnerId: process.env.MATRIX_CLERK_USER_ID });
  // Live view of agent browser runs (spec 2787 browser-use): relay, ticket issuer and socket.
  const browserView = createBrowserViewWiring({ ownerId: terminalRuntimeOwnerId ?? "owner", screencastFor: (id) => sharedBrowserRuntime?.broker.screencastFor(id) ?? null,
    ownerInput: async (id, calls) => (await sharedBrowserRuntime?.broker.ownerInput(id, calls)) ?? false });
  const terminalRuntimeOwnerIds = terminalRuntimeOwnerId
    ? [terminalRuntimeOwnerId]
    : process.env.NODE_ENV === "production" ? [] : ["default"];
  const toolOutputKey = await tryLoadToolOutputKey(homePath);
  const projectOwnerToolOutput = createOwnerToolOutputProjection(toolOutputKey, terminalRuntimeOwnerIds);
  const codingAgentProjectManager = createProjectManager({
    homePath, ownerDatabase: () => kyselyInstance, runtimeSlot: process.env.MATRIX_RUNTIME_SLOT?.trim() || "primary",
  });
  const conversationContextResolver = createConversationContextResolver(codingAgentProjectManager);
  const codingAgentWorktreeManager = createWorktreeManager({ homePath });
  const { codingAgentFileStore, filePreviewService } = createCodingAgentFilePreviewWiring({
    homePath,
    ownerId: process.env.MATRIX_USER_ID,
    principalOwnerIds: codingAgentOwnerIds,
    projects: {
      getProjectBySlug: (projectSlug) => codingAgentProjectManager.getProject(projectSlug),
    },
    worktrees: codingAgentWorktreeManager,
    canAccessHomePath: (principal, path) => chatRepository?.ownsAttachmentPath({
      type: "personal",
      ownerId: principal.userId,
    }, path) ?? Promise.resolve(false),
  });
  const codingAgentSourceControlStore = createCodingAgentSourceControlStore({
    homePath,
    ownerId: process.env.MATRIX_USER_ID,
    principalOwnerIds: codingAgentOwnerIds,
    worktrees: codingAgentWorktreeManager,
  });
  const workspaceEventPublisher = createWorkspaceEventPublisher({
    eventStore: workspaceEventStore,
    onSessionStopped: (session) => codingAgentSessionStopReconciler.handleSessionStopped(session),
  });
  const codingAgentProviders: CodingAgentProviderAdapter[] = [];
  const codingAgentRegistryProviders: CodingAgentProviderAdapter[] = [];
  let providerSettingsStore: ProviderSettingsStore | undefined;
  const nativeCodexRuntime = createNativeCodexRuntime({
    homePath, executable: codexExecutable, ownerIds: terminalRuntimeOwnerIds,
    environment: () => codexNativeEnvironment(homePath, buildSettingsAccountEnvironment(homePath), process.env.CODEX_HOME),
    profileGuard: nativeProviderProfileGuard,
    getSettings: () => providerSettingsStore,
    getRuntime: () => codingAgentWorkspaceRuntime,
  });
  // S08: the owner's Provider V3 snapshot reader is built after the owner database, so the
  // collaboration runtime receives a lazy reader; it is only consulted at policy writes and
  // run admission, never during construction, and reads fail closed until the service exists.
  const collaborationProviderSnapshots = createLazyProviderSnapshotReader();
  const harnessSettingsReader = {
    getSnapshot: () => {
      if (!providerSettingsStore) throw new Error("Provider settings are unavailable");
      return providerSettingsStore.getSnapshot();
    },
  };
  const backgroundAgentRuntime = createBackgroundAgentRuntime({ homePath });
  const backgroundChatProjection = createBackgroundChatProjection();
  // Public workspace sessions and coding-agent threads share native admission,
  // runtime ownership and the single shutdown path, even without installed agents.
  let retireTerminalRoutineSource: import("./terminal/canonical-launch.js").CanonicalTerminalLaunch["fence"] | undefined;
  let preparedTerminalLaunch: import("./terminal/workspace-launch.js").WorkspaceTerminalLaunch | undefined = undefined;
  const codingAgentSessionManager = createAgentSessionManager({
    homePath,
    worktreeManager: codingAgentWorktreeManager,
    agentLauncher: agentCredentialLauncher,
    resolveNativeCodexSubscription: nativeCodexRuntime.resolveSubscription,
    issueMatrixCoreMcp: ({ ownerId, sessionId, readOnly }) => issueCoreMcpRunCapability(ownerId, sessionId, readOnly ? "discovery" : "call"),
    beforeProjectSessionRemove: nativeCodexRuntime.beforeProjectSessionRemove,
    terminalRuntime: terminalWorkspaceRuntime,
    terminalLaunch: input => preparedTerminalLaunch ? preparedTerminalLaunch(input) : Promise.resolve(undefined),
    backgroundRuntime: backgroundAgentRuntime,
  });
  codingAgentWorkspaceRuntime = createWorkspaceSessionOrchestrator({
    homePath,
    projectManager: codingAgentProjectManager,
    worktreeManager: codingAgentWorktreeManager,
    agentSessionManager: codingAgentSessionManager,
    onClose: () => codingAgentSessionManager.shutdown(),
    agentSandbox: createAgentSandbox({ homePath }),
    sessionRuntimeBridge: workspaceSessionRuntimeBridge,
    eventPublisher: workspaceEventPublisher,
  });
  if (codingAgentWorkspaceAgents.length > 0) {
    codexEventBridge = codexExecutable
      ? createCodexEventBridge({
        homePath,
        codexExecutable,
        isExecutionIdle: createCodexExecutionIdleProof({ sessions: () => codingAgentWorkspaceRuntime,
          control: createCodexControlClient({ homePath }), backgroundRuntime: backgroundAgentRuntime }),
        isRuntimeAlive: (sessionId: string) => {
          const sessions = codingAgentWorkspaceRuntime;
          return sessions
            ? isWorkspaceSessionRuntimeAlive(sessionId, sessions, terminalWorkspaceRuntime, backgroundAgentRuntime)
            : Promise.resolve(false);
        },
      })
      : undefined;
    const providerSet = createWorkspaceCodingAgentProviderSet({
      agents: codingAgentWorkspaceAgents,
      runtime: codingAgentWorkspaceRuntime,
      homePath,
      codexEvents: codexEventBridge,
      backgroundRuntime: backgroundAgentRuntime,
      codexAdmission: nativeCodexRuntime.admission,
      codexControl: codexExecutable ? createCodexControlClient({ homePath }) : undefined,
      sharedBrowserEnabled: !!sharedBrowserRuntime && !!codexExecutable,
      pi: {
        resolveCredentialLaunch: createCodingHarnessCredentialResolver({
          harness: "pi",
          homePath,
          settings: harnessSettingsReader,
          fundedProvider: fundedCredentialProvider,
        }),
      },
      opencode: {
        issueMatrixCoreMcp: issueOpenCodeCoreMcpRunCapability,
        resolveCredentialLaunch: createCodingHarnessCredentialResolver({
          harness: "opencode",
          homePath,
          settings: harnessSettingsReader,
          fundedProvider: fundedCredentialProvider,
        }),
      },
    });
    codingAgentApprovalsEnabled = providerSet.approvalsEnabled;
    codingAgentProviders.push(...providerSet.executionProviders);
    codingAgentRegistryProviders.push(...providerSet.registryProviders);
  } else if (process.env.MATRIX_CODING_AGENTS_FAKE_PROVIDER === "1") {
    const fakeProvider = createFakeCodingAgentProvider({ providerId: "codex" });
    codingAgentProviders.push(fakeProvider);
    codingAgentRegistryProviders.push(fakeProvider);
  }
  const codingAgentProviderAdmission = createCodexHarnessAdmission({ homePath });
  codingAgentThreadStore = codingAgentProviders.length > 0
    ? createCodingAgentThreadStore({
      homePath,
      providers: codingAgentProviders,
      providerAdmission: codingAgentProviderAdmission,
      restoreProviderThread: async (thread) => {
        const restored = !!codingAgentWorkspaceRuntime && !!codexEventBridge
          && await restoreBackgroundChatThread({ thread, sessions: codingAgentWorkspaceRuntime, events: codexEventBridge });
        if (restored) backgroundChatProjection.track(thread);
        return restored;
      },
      relationValidator: createCodingAgentThreadRelationValidator({
        projectManager: codingAgentProjectManager,
        taskManager: createTaskManager({ homePath }),
        principalOwnerIds: codingAgentOwnerIds,
      }),
      projectionPublisher: (change) =>
        workspaceEventPublisher.publishCodingAgentThreadProjection(change),
    })
    : undefined;
  if (codingAgentThreadStore) {
    codexEventBridge?.attachThreadStore(codingAgentThreadStore);
    backgroundChatProjection.attach(codingAgentThreadStore);
  }
  const codingAgentProviderRegistry = createCodingAgentProviderRegistry({
    providers: codingAgentRegistryProviders,
    agentCredentials: agentCredentialService,
    invalidateCredentialDetection: nativeCodexRuntime.withIdentityInvalidation(agentCredentialLauncher.invalidateCredentialDetection),
  });
  const codingAgentWorkspaceEnabled = Boolean(codingAgentThreadStore);
  const codingAgentTurnLifecycle = await createCodingAgentTurnLifecycle({
    store: codingAgentThreadStore,
    providers: codingAgentProviders,
    logFailure: logBestEffortFailure,
  });
  const codingAgentTurnsEnabled = codingAgentTurnLifecycle.turnsEnabled;
  if (codingAgentThreadStore) {
    void codingAgentSessionStopReconciler.attachThreadStore(codingAgentThreadStore).catch((err: unknown) => {
      console.warn("[coding-agents] Failed to flush pending session stops:", err instanceof Error ? err.message : String(err));
    });
  }
  const codingAgentThreadStream = codingAgentThreadStore
    ? createCodingAgentThreadStream({ threads: codingAgentThreadStore })
    : undefined;
  const codingAgentProjectSummaryStore = createOwnerCodingAgentProjectSummaryStore({
    homePath,
    threads: codingAgentThreadStore,
    principalOwnerIds: codingAgentOwnerIds,
  });
  const codingAgentProjectWorkspaceStore = createOwnerCodingAgentProjectWorkspaceStore({
    homePath,
    threads: codingAgentThreadStore,
    principalOwnerIds: codingAgentOwnerIds,
  });
  const codingAgentPreviewSummaryStore = createCodingAgentPreviewSummaryStore({
    homePath,
    previewManager: createPreviewManager({ homePath }),
    ownerId: process.env.MATRIX_USER_ID,
    principalOwnerIds: codingAgentOwnerIds,
  });
  const codingAgentRuntimeSummaryService = createCodingAgentRuntimeSummaryService({
    homePath,
    providerAdmission: codingAgentProviderAdmission,
    terminalRegistry: { list: () => terminalWorkspaceRuntime.listWorkspaces() },
    providerRegistry: codingAgentProviderRegistry,
    threads: codingAgentThreadStore,
    projects: codingAgentProjectSummaryStore,
    previews: codingAgentPreviewSummaryStore,
    capabilities: {
      projectWorkspace: true,
      conversationView: true,
      kanbanView: true,
      workspace: codingAgentWorkspaceEnabled,
      sameThreadTurns: codingAgentTurnsEnabled,
      approvals: codingAgentApprovalsEnabled,
      review: true,
      preview: true,
      files: true,
      sourceControl: true,
    },
    terminalOwnerId: process.env.MATRIX_USER_ID,
    filesOwnerId: process.env.MATRIX_USER_ID,
  });
  const integrationCapabilityService = createIntegrationCapabilityService({
    getConnectedCapabilityIds,
    onChange: (ownerId) => readinessCache.delete(ownerId),
    storagePath: join(homePath, "system", "integration-capabilities.json"),
  });
  const agentActionAuditService = createAgentActionAuditService();
  const draftActionService = createDraftActionReadinessService();
  const unavailableCodingSetup: CodingSetupStatus = {
    githubConnected: false,
    selectedProject: null,
    issueSourceConfigured: false,
    terminalReady: false,
    activeAgents: ["hermes"],
    handoffStatus: "idle",
  };
  const readinessService = createReadinessService({
    repository: readinessRepository,
    cache: readinessCache,
    agentCredentials: agentCredentialService,
    integrationCapabilities: integrationCapabilityService,
    codingSetup: {
      getCodingSetup: async () => unavailableCodingSetup,
    },
  });
  const toolPackService = createToolPackService({
    repository: toolPackRepository,
    installer: createHostToolPackInstaller(),
  });
  const adminControlService = createAdminControlService({
    agentCredentials: agentCredentialService,
    integrations: integrationCapabilityService,
    readiness: readinessService,
  });

  // App data layer (Postgres-backed when DATABASE_URL is set)
  const databaseUrl = process.env.DATABASE_URL;
  let appDb: AppDb | null = null;
  let queryEngine: QueryEngine | null = null;
  let kvStore: KvStore | null = null;
  let appRegistry: AppRegistry | null = null;
  let kyselyInstance: Kysely<any> | null = null;
  let canvasRepository: CanvasRepository | null = null;
  let osViewStateRepository: OsViewStateRepository | null = null;

  // Apps whose Postgres schema we've already ensured this process lifetime.
  // The startup loop pre-registers shipped apps, but apps BUILT in-OS after boot
  // aren't in that pass — so the bridge lazily provisions their schema from the
  // manifest on first query (otherwise every new app 500s until a restart).
  const provisionedAppSlugs = new Set<string>();
  const provisionedAppSlugOrder: string[] = [];
  const PROVISIONED_SLUGS_CAP = 500;
  function rememberProvisionedAppSlug(storageSlug: string): void {
    if (provisionedAppSlugs.has(storageSlug)) return;
    provisionedAppSlugs.add(storageSlug);
    provisionedAppSlugOrder.push(storageSlug);
    while (provisionedAppSlugOrder.length > PROVISIONED_SLUGS_CAP) {
      const oldest = provisionedAppSlugOrder.shift();
      if (oldest) provisionedAppSlugs.delete(oldest);
    }
  }

  async function ensureAppProvisioned(storageSlug: string): Promise<void> {
    const registry = appRegistry;
    if (!registry || !storageSlug || provisionedAppSlugs.has(storageSlug)) return;
    if (!isSafeName(storageSlug)) return;
    try {
      const { loadAppManifest } = await import("./app-manifest.js");
      const apps = await listApps(homePath, { includeInactiveDesigns: true });
      let shouldCacheProvisionAttempt = false;
      for (const app of apps) {
        if (!app.file.includes("/")) continue;
        const relDir = app.file.replace(/\/index\.html$/, "").replace(/\.html$/, "");
        if (normalizeAppStorageSlug(relDir) !== storageSlug) continue;
        const manifest = loadAppManifest(join(homePath, "apps", relDir));
        if (!manifest) {
          console.warn(`[app-db] Lazy provisioning skipped for ${relDir}: manifest could not be loaded`);
          break;
        }
        shouldCacheProvisionAttempt = true;
        const tables = manifest.storage?.tables as
          | Record<string, { columns: Record<string, string>; indexes?: string[]; uniqueIndexes?: string[] }>
          | undefined;
        if (tables && Object.keys(tables).length > 0) {
          await registry.register({
            slug: storageSlug,
            name: manifest.name,
            description: manifest.description,
            version: manifest.version,
            author: manifest.author,
            category: manifest.category,
            tables,
          });
          console.log(`[app-db] Lazily provisioned schema for ${relDir} (slug ${storageSlug})`);
        }
        break;
      }
      // Cache matched apps even when there were no tables, so we don't rescan
      // on every query. Do not cache missing/corrupt manifests; those can be
      // fixed by an in-OS build without restarting the gateway.
      if (shouldCacheProvisionAttempt) rememberProvisionedAppSlug(storageSlug);
    } catch (err) {
      console.error(`[app-db] Lazy provisioning failed for ${storageSlug}:`, (err as Error).message);
    }
  }
  let canvasService: CanvasService | null = null;
  let canvasSubscriptionHub: CanvasSubscriptionHub | null = null;
  let canvasCleanupTimer: ReturnType<typeof setInterval> | null = null;
  let chatIdleReaper: ReturnType<typeof createChatIdleReaper> | null = null;
  let canonicalChatEventStream: ReturnType<typeof createGatewayChatEventStream> | null = null;
  let canonicalChatOrchestrator: CanonicalChatOrchestrator | null = null;
  let nativeClaudeChatRuntime: GatewayNativeClaudeChatRuntime | null = null;
  let nativeClaudeRecovery: Parameters<typeof startGatewayClaudeNativeRecovery>[0] | undefined;
  let canonicalChatRuntime: Awaited<ReturnType<typeof createCanonicalChatRuntime>> | null = null;
  let canonicalChatExecutionRoots: ChatExecutionRootResolver | null = null;
  let canonicalChatCollaborationGuard: ReturnType<typeof createDiscussionOnlyChatExecutionGuard> | null = null;
  let gatewayCollaboration: GatewayCollaborationRuntime | null = null;
  let scopeRuntimeHost: ScopeRuntimeHost | undefined;
  let botServices: BotServices | undefined;
  let companyBotSetup: ReturnType<typeof createCompanyBotSetup>;
  let slackRuntime: Awaited<ReturnType<typeof startOwnerSlack>> | undefined;
  let chatUsageRuntime: ChatUsageRuntime | undefined;
  let messagingRepository: MessagingKyselyRepository | null = null;
  // Collaboration wiring always constructs (S20): there is no release flag.
  // Incomplete configuration or a missing owner database registers the
  // fail-closed routes below instead of skipping construction.
  const collaborationHealth = describeGatewayCollaborationConfiguration(process.env);
  const collaborationConfig = collaborationHealth.configured ? loadGatewayCollaborationConfig(process.env) : null;
  let collaborationFailClosedReason: GatewayCollaborationConfigurationFailure | null = collaborationHealth.configured
    ? null
    : collaborationHealth.reason;
  const ownerDatabaseStartup = await initializeOwnerDatabaseServices({
    googlePilot,
    databaseUrl,
    homePath,
    collaborationConfig,
    initialFailureReason: collaborationFailClosedReason,
    providerSnapshotReader: collaborationProviderSnapshots.reader,
    codingAgentProjectManager,
    codingAgentWorktreeManager,
    terminalWorkspaceRuntime,
    retireTerminalRoutineSource: (ref, incarnation) => retireTerminalRoutineSource?.(ref, incarnation),
    terminalRuntimeOwnerIds,
    projectOwnerToolOutput,
    capture: (event, options) => posthogErrorTracker.captureEvent(event, options),
    runningVersion,
    getCanonicalChatOrchestrator: () => canonicalChatOrchestrator,
    rememberProvisionedAppSlug,
    logBestEffortFailure,
  });
  const ownerDatabaseServices = ownerDatabaseStartup.services;
  collaborationFailClosedReason = ownerDatabaseStartup.failClosedReason;
  appDb = ownerDatabaseServices?.appDb ?? null;
  queryEngine = ownerDatabaseServices?.queryEngine ?? null;
  kvStore = ownerDatabaseServices?.kvStore ?? null;
  appRegistry = ownerDatabaseServices?.appRegistry ?? null;
  kyselyInstance = ownerDatabaseServices?.kyselyInstance ?? null;
  canvasRepository = ownerDatabaseServices?.canvasRepository ?? null;
  osViewStateRepository = ownerDatabaseServices?.osViewStateRepository ?? null;
  canvasService = ownerDatabaseServices?.canvasService ?? null;
  canvasSubscriptionHub = ownerDatabaseServices?.canvasSubscriptionHub ?? null;
  canvasCleanupTimer = ownerDatabaseServices?.canvasCleanupTimer ?? null;
  chatRepository = ownerDatabaseServices?.chatRepository ?? null;
  if (chatRepository) gmailChat.bindContexts(createChatGmailContextInspector(chatRepository.kysely));
  const chatSeams = chatRepository ? createChatSeams({ db: chatRepository.kysely as never, addOutboxObserver: chatRepository.addOutboxObserver.bind(chatRepository) }) : null; // WS-5 D3 seams (run settled, turn boundary, ephemeral context)
  if (googlePilot.enabled && (!chatRepository || !ownerDatabaseServices?.googleCopies)) throw new Error('Google pilot unavailable');
  canonicalChatEventStream = ownerDatabaseServices?.chatEventStream ?? null;
  canonicalChatExecutionRoots = ownerDatabaseServices?.chatExecutionRoots ?? null;
  canonicalChatCollaborationGuard = ownerDatabaseServices?.chatCollaborationGuard ?? null;
  gatewayCollaboration = ownerDatabaseServices?.collaboration ?? null;
  // After collaboration, so kernel terminal tools pass the same project fences as HTTP.
  const terminalAgents = createTerminalAgentServices({
    runtime: terminalWorkspaceRuntime,
    homePath,
    terminalOwnerIds: terminalRuntimeOwnerIds,
    runtimeSlot: process.env.MATRIX_RUNTIME_SLOT?.trim() || "primary",
    resolveFolderProject: codingAgentProjectManager.ensureFolderProject,
    projectAdmission: createTerminalWorkspaceProjectAdmission({
      runtime: terminalWorkspaceRuntime,
      terminalOwnerIds: terminalRuntimeOwnerIds,
      ...(gatewayCollaboration ? { projectOperationAdmission: gatewayCollaboration.projectOperationAdmission } : {}),
    }),
    ...(herdrSessions ? { herdr: herdrSessions } : {}),
  });
  terminalAgentServices = terminalAgents;
  herdrSessions?.start();
  try {
    localTerminalAgentToken = await createLocalTerminalAgentToken({ homePath });
  } catch (error) {
    // In-terminal calls then fail with local_gateway_unavailable; everything else is unaffected.
    console.warn("[terminal-agent] local terminal token unavailable:", error instanceof Error ? error.name : "unknown_error");
  }
  messagingRepository = ownerDatabaseServices?.messagingRepository ?? null;

  const osViewTools = createTrustedOsViewAgentTools({
    repository: osViewStateRepository, ownerId: process.env.MATRIX_USER_ID, homePath, broadcastToOwner,
  });
  // One document service for the kernel tools and the `/api/office` routes: one per-path lock.
  const officeDocuments = createGatewayOfficeDocuments({ homePath, projects: codingAgentProjectManager, projectOperationAdmission: gatewayCollaboration?.projectOperationAdmission });
  const executionAdmissionFence = createExecutionAdmissionFence();
  const mcpBuiltinPreferences = kyselyInstance && terminalRuntimeOwnerId
    ? createMcpBuiltinPreferences(kyselyInstance, terminalRuntimeOwnerId, process.env.MATRIX_RUNTIME_SLOT || "primary")
    : null;
  const dispatcher: Dispatcher = createDispatcher({
    homePath,
    executionAdmissionFence,
    model: config.model,
    maxTurns: config.maxTurns,
    spawnFn: config.spawnFn,
    onAiGeneration: recordAiGeneration,
    fundedCredentialProvider,
    osViewTools,
    ownerAudioTranscriber: speechRuntime.ownerAudioTranscriber,
    readDisabledMcpBuiltins: mcpBuiltinPreferences?.readForRun,
    terminalTools: terminalAgents.kernelTools,
    documentTools: officeDocuments.routes,
  });

  const { syncR2, syncPeerRegistry, syncDeps } = await initializeSyncInfrastructure(kyselyInstance);
  if (gatewayCollaboration && syncR2) {
    try { await gatewayCollaboration.enableOrganizationDrive(syncR2); }
    catch (error: unknown) {
      console.warn("[organization-drive] startup unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }

  const geminiLiveConnection: GeminiLiveConnection =
    internalPlatformUrl && internalPlatformToken && internalHandle
      ? { proxy: { platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle } }
      : process.env.GEMINI_API_KEY ?? "";


  const appGrants = createAppOsGrantStore({ homePath });
  const homeMirrorLifecycle = createGatewayHomeMirrorLifecycle({
    appManifests: appGrants,
    enabled: process.env.MATRIX_HOME_MIRROR === "true",
    homeRoot: homePath,
    syncR2,
    kyselyInstance,
    peerRegistry: syncPeerRegistry,
  });
  const homeMirrorReadiness = homeMirrorLifecycle.readiness;

  internalIntegrationBaseUrl =
    internalPlatformUrl && internalHandle
      ? `${internalPlatformUrl}/internal/containers/${internalHandle}/integrations`
      : null;

  function logBestEffortFailure(context: string, err: unknown): void {
    console.warn(
      `[gateway] ${context}:`,
      err instanceof Error ? err.message : String(err),
    );
  }

  function logUnexpectedJsonParseFailure(context: string, err: unknown): void {
    if (!(err instanceof SyntaxError)) {
      logBestEffortFailure(context, err);
    }
  }

  function logUnexpectedWsSendFailure(context: string, err: unknown): void {
    if (!(err instanceof Error && /not open|not opened|closed/i.test(err.message))) {
      logBestEffortFailure(context, err);
    }
  }

  // Platform integration services are constructed before auth and mounted below it.
  const platformIntegrations = await initializePlatformIntegrations({
    env: process.env,
    broadcast,
  });
  platformDb = platformIntegrations.db;
  const pipedreamClient = platformIntegrations.client;
  const integrationRoutes = platformIntegrations.routes;
  const resolveIntegrationUserId = platformIntegrations.resolveUserId;

  function logHealing(message: string) {
    const timestamp = new Date().toISOString();
    const line = `[${timestamp}] [heal] ${message}\n`;
    const logPath = join(homePath, "system/activity.log");
    appendFileAsync(logPath, line).catch((err: unknown) => {
      if (err instanceof Error) {
        console.warn("[heal] failed to append activity log:", err.message);
      } else {
        console.warn("[heal] failed to append activity log:", String(err));
      }
    });
  }

  function broadcast(msg: ServerMessage) {
    const json = JSON.stringify(msg);
    const dead: WSContext[] = [];
    for (const ws of clients) {
      try {
        ws.send(json);
      } catch (error: unknown) {
        console.warn("[gateway] WebSocket broadcast failed:", error instanceof Error ? error.name : "UnknownError");
        dead.push(ws);
      }
    }
    for (const ws of dead) {
      if (clients.delete(ws)) wsConnectionsActive.dec();
    }
  }

  function broadcastToOwner(ownerId: string, msg: ServerMessage) {
    const json = JSON.stringify(msg);
    const dead: WSContext[] = [];
    for (const ws of clients) {
      if (clientOwnerIds.get(ws) !== ownerId) continue;
      try {
        ws.send(json);
      } catch (error: unknown) {
        console.warn("[gateway] Owner WebSocket broadcast failed:", error instanceof Error ? error.name : "UnknownError");
        dead.push(ws);
      }
    }
    for (const ws of dead) {
      if (clients.delete(ws)) wsConnectionsActive.dec();
    }
  }

  function broadcastError(message: string) {
    broadcast({ type: "kernel:error", message });
  }

  function evictOldestMainWsClientIfNeeded() {
    while (clients.size >= MAX_MAIN_WS_CLIENTS) {
      const oldestClient = clients.values().next().value as WSContext | undefined;
      if (!oldestClient) {
        return;
      }

      clients.delete(oldestClient);
      wsConnectionsActive.dec();
      try {
        oldestClient.close(1013, "Too many active WebSocket clients");
      } catch (err) {
        console.warn("[gateway] Failed to close evicted WebSocket client:", err);
      }
      console.warn("[gateway] Evicted oldest main WebSocket client due to client cap");
    }
  }

  async function finalizeWithSummary(sid: string) {
    try {
      await conversationLifecycle.finalize(sid);
      const conv = conversations.get(sid);
      if (conv && conv.messages.length > 0) {
        const summaryMessages = conv.messages
          .filter((message) => message.role !== "system")
          .map((message) => ({
            role: message.role as "user" | "assistant",
            content: message.content,
          }));
        const summary = summarizeConversation({ id: conv.id, messages: summaryMessages });
        if (summary) saveSummary(homePath, sid, summary);
      }
    } catch (err: unknown) {
      logBestEffortFailure(`Summary finalization failed for session ${sid}`, err);
    }
  }

  const heartbeat: Heartbeat = createHeartbeat({
    homePath,
    onHealthFailure: async (target, error) => {
      const modulePath = join(homePath, "modules", target.name);

      logHealing(`Module "${target.name}" failed health checks: ${error}`);
      broadcastError(`Module "${target.name}" is unhealthy: ${error}. Attempting auto-heal...`);

      backupModule(homePath, target.name, modulePath);

      const healPrompt =
        `[HEAL] Module "${target.name}" has failed health checks. ` +
        `Error: ${error}. Port: ${target.port}. Path: ${modulePath}. ` +
        `Health endpoint: ${target.healthPath}. ` +
        `A backup has been created at ${join(homePath, ".backup", target.name)}. ` +
        `Diagnose and fix the issue.`;

      try {
        await dispatcher.dispatch(healPrompt, undefined, () => {}, undefined, undefined, { fundedRequestClass: "background" });

        const result = await checkModuleHealth(target.port, target.healthPath, 5000);
        if (result.ok) {
          logHealing(`Module "${target.name}" healed successfully`);
          broadcastError(`Module "${target.name}" has been healed.`);
        } else {
          restoreModule(homePath, target.name, modulePath);
          logHealing(`Healing failed for "${target.name}": ${result.error}. Restored from backup.`);
          broadcastError(`Auto-heal failed for "${target.name}". Restored from backup.`);
        }
      } catch (err) {
        restoreModule(homePath, target.name, modulePath);
        const msg = err instanceof Error ? err.message : "Unknown error";
        logHealing(`Healing error for "${target.name}": ${msg}. Restored from backup.`);
        broadcastError(`Auto-heal error for "${target.name}": ${msg}. Restored from backup.`);
      }
    },
  });

  heartbeat.start();

  const watchdog: Watchdog = createWatchdog({
    homePath,
    onRevert: (commitMsg) => {
      logHealing(`Watchdog reverted evolver commit: ${commitMsg}`);
      broadcastError(`Evolver change reverted: ${commitMsg}`);
    },
  });

  const notificationPresence = createNotificationPresenceRuntime({
    db: ownerDatabaseServices?.kyselyInstance ?? null, env: process.env, warn: logBestEffortFailure,
    sendTest: deviceId => ownerDatabaseServices?.notificationRouter?.testBanner?.(deviceId),
  });
  if (ownerDatabaseServices) ownerDatabaseServices.notificationPresence = notificationPresence.registry;
  const configPath = join(homePath, "system/config.json");
  const { channelManager, pushAdapter, closeChannels, ready: channelsReady } = initializeGatewayChannels({
    homePath, configPath, dispatcher, conversations, codingAgentThreadStore,
    codingAgentNotificationPreferenceStore, finalizeWithSummary, logBestEffortFailure, channelStt: speechRuntime.channelStt,
    pushTokens: ownerDatabaseServices?.pushTokens ?? null, notificationServices: ownerDatabaseServices,
  });

  // Cron: ~/system/cron.json jobs; agent jobs run through the dispatcher with run history in owner Postgres.
  const { cronService, cronRuns, stopCron } = await startGatewayCron({ homePath, ownerDatabase: kyselyInstance, dispatcher,
    channelManager, conversations, finalize: finalizeWithSummary, catchUpAfter: channelsReady, logBestEffortFailure,
    routines: () => botServices?.routines, ownerIds: terminalRuntimeOwnerIds });

  // Heartbeat runner -- periodic kernel invocation
  const heartbeatConfig = readHeartbeatConfig(configPath, logBestEffortFailure);
  const proactiveHeartbeat: HeartbeatRunner = createHeartbeatRunner({ homePath, dispatcher, channelManager, ...heartbeatConfig });
  proactiveHeartbeat.start();

  let approvalPolicy: ApprovalPolicy = DEFAULT_APPROVAL_POLICY;
  try {
    if (existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      if (cfg.approval) {
        approvalPolicy = { ...DEFAULT_APPROVAL_POLICY, ...cfg.approval };
      }
    }
  } catch (err: unknown) {
    logBestEffortFailure("Failed to load approval config", err);
  }

  const interactionLogger: InteractionLogger = createInteractionLogger(homePath);

  // Plugin system
  const pluginRegistry: PluginRegistry = createPluginRegistry();
  const hookRunner: HookRunner = createHookRunner(pluginRegistry);
  let loadedPlugins: LoadedPlugin[] = [];

  let pluginsConfig: { list?: string[]; configs?: Record<string, Record<string, unknown>> } = {};
  try {
    if (existsSync(configPath)) {
      const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
      pluginsConfig = cfg.plugins ?? {};
    }
  } catch (err: unknown) {
    logBestEffortFailure("Failed to load plugin config", err);
  }

  const provisioner = createProvisioner({
    homePath,
    dispatcher,
    broadcast,
  });

  let jevService: ReturnType<typeof createJevService> | null = null;
  let jevRuntime: Awaited<ReturnType<typeof initializeJevRuntime>> = null;
  try {
    jevRuntime = await initializeJevRuntime({
      db: kyselyInstance,
      databaseUrl: kyselyInstance ? databaseUrl : undefined,
      credentialProvider: fundedCredentialProvider,
      fundedRuntimeEnabled: Boolean(fundedAiRuntimeConfig),
    });
    jevService = jevRuntime?.service ?? null;
  } catch (error) {
    console.error("[jev] Failed to initialize:", error instanceof Error ? error.name : "UnknownError");
  }
  // Keep recipe authority, transport, launch policy and route composition in
  // inbox-production; this large entry point supplies existing dependencies only.
  const jevInboxOwnerId = process.env.MATRIX_USER_ID?.trim();
  const jevInboxRuntime = jevInboxOwnerId ? createProductionJevInboxRuntime({
    homePath, ownerId: jevInboxOwnerId, fundedOwnerId: fundedAiRuntimeConfig?.identity.ownerId,
    settings: { getSnapshot: options => {
      if (!providerSettingsStore) throw new Error("Provider settings are unavailable");
      return providerSettingsStore.getSnapshot(options);
    } },
    runtimeSource: Object.assign((signal: AbortSignal) => agentRuntimeServices.systemRuntimeSources.hermes(signal),
      { invalidate: () => agentRuntimeServices.systemRuntimeSources.hermes.invalidate?.() }),
    getAgent: (ownerId, agentId) => canonicalChatRuntime?.agents.get({ type: "personal", ownerId }, agentId) ?? Promise.resolve(null),
    service: jevService, batchStore: jevRuntime?.batchStore, summary: fundedAiFundingSummaryReader,
    routes: fundedAiRuntimeConfig ? createFundedAiRouteReadinessClient(fundedAiRuntimeConfig) : undefined,
    internalBaseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken, db: platformDb, pipedream: pipedreamClient,
  }) : null;

  watcher.on((change) => {
    broadcast(change);
    if (change.event === "unlink" && isAppManifestPath(change.path)) void appGrants.recheck();
    if (change.path === "system/setup-plan.json") {
      provisioner.onSetupPlanChange().catch((err: Error) => {
        broadcastError(`Provisioning error: ${err.message}`);
      });
    }
    if (change.path === "system/cron.json") {
      cronService.stop();
      cronService.start();
    }
  });

  // Only docker-compose.dev.yml enables this local development escape hatch.
  const APP_AUTH_DEV_BYPASS = process.env.MATRIX_DEV_APP_AUTH_BYPASS === "1";
  if (APP_AUTH_DEV_BYPASS) {
    console.warn(
      "[gateway] MATRIX_DEV_APP_AUTH_BYPASS=1 — null-origin CORS + app-session auth relaxed for LOCAL DEV ONLY. Never enable in production.",
    );
  }
  // Before CORS and auth, so a refused browser origin reaches neither.
  registerBrowserOriginGates(app, { env: process.env, allowedOrigins: allowedOriginController });
  const privateNetwork = await createPrivateNetworkRuntime({ env: process.env, homePath, db: kyselyInstance });
  app.use("*", privateNetwork.identity); // Spec 2701: foreign Tailscale identities fail before bearer auth.
  const publicApiGate = createGatewayHostFeatureGate(process.env);
  registerGatewayAccessMiddleware(app, {
    resolveAllowedOrigin: allowedOriginController.resolve,
    devAppAuthBypass: APP_AUTH_DEV_BYPASS,
    authToken: process.env.MATRIX_AUTH_TOKEN,
    auth: {
      resolveMatrixMcpRunContext: matrixMcpCapabilities.resolveRunContext,
      localTerminalAgentToken: () => localTerminalAgentToken?.token,
      readApiPublicKey: publicApiGate.apiPublicKey,
      verifyTerminalTabToken: terminalTabCredentials.verify,
    },
  });
  notificationPresence.registerRoutes(app, upgradeWebSocket);
  app.route("/api/desktop-pairing", await createRuntimeDesktopPairingRoutes({ ownerDatabase: kyselyInstance }));
  app.route("/api/system/private-network", privateNetwork.routes);
  app.route("/api/speech", speechRuntime.routes);
  const managedFeatureRestart = createManagedFeatureRestartCoordinator({
    fence: executionAdmissionFence, hasBoundScopeWorker: () => botServices?.hasBoundScopeWorker ?? false,
    isIdle: () => dispatcher.activeCount === 0 && dispatcher.queueLength === 0
      && (codingAgentThreadStore?.idleForRestart ?? true) && (canonicalChatOrchestrator?.idleForRestart ?? true),
  });
  app.route("/api/internal/platform-speech", createPlatformSpeechHostConfigRoutes({
    scheduleRestart: managedFeatureRestart.schedule,
  }));
  app.route("/api/internal/platform-funded-ai", createPlatformFundedAiHostConfigRoutes({
    isIdle: managedFeatureRestart.isIdle,
    scheduleRestart: managedFeatureRestart.schedule,
  }));
  const fundedOwnerIds = new Set([
    fundedAiRuntimeConfig?.identity.ownerId,
    process.env.MATRIX_USER_ID?.trim(),
  ].filter((value): value is string => Boolean(value)));
  app.route("/api/jev", jevInboxRuntime?.routes ?? createJevRoutes({
    service: jevService,
    resolveOwnerId: (c) => {
      const principal = requireRequestPrincipal(c);
      return fundedAiRuntimeConfig && fundedOwnerIds.has(principal.userId)
        ? fundedAiRuntimeConfig.identity.ownerId
        : null;
    },
  }));
  app.route("/api/onboarding", createReadinessRoutes({ service: readinessService }));
  app.route("/api/onboarding", createToolPackRoutes({ service: toolPackService }));
  app.route("/api/agents", createAgentCredentialRoutes({ service: agentCredentialService }));
  registerGatewayCodingAgentRoutes(app, {
    service: codingAgentRuntimeSummaryService,
    projectWorkspaces: codingAgentProjectWorkspaceStore,
    projects: codingAgentProjectManager,
    threads: codingAgentThreadStore,
    turns: codingAgentTurnsEnabled ? codingAgentThreadStore : undefined,
    reviews: codingAgentReviewSummaryStore,
    files: codingAgentFileStore,
    sourceControl: codingAgentSourceControlStore,
    notificationPreferences: codingAgentNotificationPreferenceStore.preferences,
    notificationDatabase: kyselyInstance,
    onNotificationOpened: id => ownerDatabaseServices?.notificationRouter?.onOpened(id),
    projectOperationAdmission: gatewayCollaboration?.projectOperationAdmission,
  });
  app.route("/api/integrations", createIntegrationCapabilityRoutes({
    service: integrationCapabilityService,
    audit: agentActionAuditService,
  }));
  app.route("/api/data-imports", await createRuntimeDataImportRoutes({
    ownerDatabase: kyselyInstance, homePath, runtimeOwnerIds: terminalRuntimeOwnerIds,
    transport: internalIntegrationBaseUrl && internalPlatformToken
      ? createPlatformIntegrationTransport({ baseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken })
      : integrationRoutes ? createLocalIntegrationTransport(integrationRoutes) : null,
  }));
  app.route("/api/admin", createAdminControlRoutes({ service: adminControlService }));
  app.route("/api/support-growth", createDraftActionRoutes({ service: draftActionService }));


  const { processManager, customMcp, browserLab } = await registerDeferredRuntimeRoutes({
    app, homePath, ownerDatabase: kyselyInstance, integrationRoutes, internalIntegrationBaseUrl, sitePublicApps: { ensureProvisioned: ensureAppProvisioned, getRecord: async (slug) => appRegistry ? appRegistry.get(slug) : null, onChange: ({ app: changedApp, key }) => broadcast({ type: "data:change", app: changedApp, key }) },
    ...(sharedBrowserRuntime && terminalRuntimeOwnerId ? { sharedBrowser: { broker: sharedBrowserRuntime.broker, ownerId: terminalRuntimeOwnerId } } : {}),
    internalPlatformToken, internalPlatformUrl, internalHandle,
    proxyIntegrationRequest: (c, targetBase, machineToken, routePrefix) =>
      proxyIntegrationRequest(c, { targetBase, machineToken, routePrefix, gmailChat: gmailChat.proxy,
        ...(previewDriveClient ? { previewDriveClient } : {}) }),
    devAppAuthBypass: APP_AUTH_DEV_BYPASS,
    upgradeWebSocket,
    isAllowedBrowserLabOrigin: (origin) => allowedOriginController.resolve(origin) === origin,
    posthogErrorTracker, ownerTelemetryDistinctId,
  });

  registerMainWebSocketRoutes({
    app, upgradeWebSocket, syncReport,
    isSyncReportSent: () => syncReportSent,
    markSyncReportSent: () => { syncReportSent = true; },
    syncPeerRegistry, conversationRuns, conversationLifecycle, conversationContextResolver,
    reconnectableAbortControllers, clients, clientOwnerIds, conversations, dispatcher,
    approvalPolicy, captureGatewayProductEvent, evictOldestMainWsClientIfNeeded,
    finalizeWithSummary, logUnexpectedJsonParseFailure,
  });

  app.get("/ws/forward", upgradeWebSocket(() => forwardTunnelHub.createHandler()));
  // After the access middleware: the view socket needs the authenticated owner principal.
  browserView.register({ app, upgradeWebSocket, getPrincipal: getOptionalRequestPrincipal, ...(terminalRuntimeOwnerId ? { ownerUserId: terminalRuntimeOwnerId } : {}) });

  registerCodingAgentThreadWebSocketRoutes({
    app, upgradeWebSocket, codingAgentThreadStream,
    logBestEffortFailure, logUnexpectedWsSendFailure,
  });

  registerVoiceWebSocketRoutes({
    app, upgradeWebSocket, homePath, geminiLiveConnection, readinessService,
    captureGatewayProductEvent, nativeProviderProfileGuard,
  });

  registerGatewayProjectFileRoutes(app, {
    homePath, filePreviewService, executionRoots: canonicalChatExecutionRoots,
    projects: codingAgentProjectManager, projectOperationAdmission: gatewayCollaboration?.projectOperationAdmission,
    officeDocumentRoutes: officeDocuments.routes, appRemoval: appGrants.removing,
  });

  const bridgeQueryBodyLimit = bodyLimit({ maxSize: 1_000_000 });
  const bridgeDataBodyLimit = bodyLimit({ maxSize: 1_000_000 });
  const upgradeBodyLimit = bodyLimit({ maxSize: 4096 });
  registerMessageLayoutRoutes({
    app, homePath, dispatcher, logBestEffortFailure, logUnexpectedJsonParseFailure,
  });

  const publicApi = registerPublicApi(app, { env: process.env, browserViewTicket: browserView.viewTicket, browserBrokerControl: async (id, action) => (await sharedBrowserRuntime?.broker.controlLedgerRun(id, action)) ?? false, gate: publicApiGate, version: runningVersion, homePath, watcher, terminal: terminalWorkspaceRuntime, terminalOwnerIds: terminalRuntimeOwnerIds, terminalEvents: terminalAgents.events, ownerDb: () => ownerDatabaseServices?.kyselyInstance ?? null });
  app.route("/", createMcpBuiltinSettingsRoutes({
    env: process.env, isEnabled: async () => Boolean(mcpBuiltinPreferences) && await publicApiGate.isEnabled("studio_v2_api"),
    read: async () => await mcpBuiltinPreferences?.read() ?? [],
    write: async (id, enabled) => await mcpBuiltinPreferences?.write(id, enabled) ?? [],
    count: () => countKernelMcpTools({ db: dispatcher.db, homePath, osViewTools,
      ownerAudioTranscriber: speechRuntime.ownerAudioTranscriber, terminalTools: terminalAgents.kernelTools,
      documentTools: officeDocuments.routes }),
  }));
  browserRunLifecycle = publicApi.browserRunLifecycle;
  const appOs = registerAppOs(app, { homePath, grants: appGrants, terminal: terminalWorkspaceRuntime, terminalOwnerIds: terminalRuntimeOwnerIds, describeSystem: publicApi.describeSystem, operationHandler: publicApi.operationHandler, publicTerminal: publicApi.handle.publicTerminal });
  registerBridgeDataRoutes(app, {
    homePath, queryEngine, appRegistry, kvStore, ensureAppProvisioned,
    broadcast, queryBodyLimit: bridgeQueryBodyLimit, dataBodyLimit: bridgeDataBodyLimit,
    logUnexpectedJsonParseFailure, projectPathAdmission: officeDocuments.projectPathAdmission,
    appFileApprovals: appOs.fileApprovals,
  });

  registerAppIntegrationCapabilities(app, {
    employeeMail: () => botServices?.mailboxes,
    homePath, ownerIds: codingAgentOwnerIds,
    integrationTransport: internalIntegrationBaseUrl && internalPlatformToken
      ? createPlatformIntegrationTransport({ baseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken })
      : integrationRoutes ? createLocalIntegrationTransport(integrationRoutes) : null,
  });

  app.route("/api/bridge/service", createIntegrationBridgeRoutes({
    platformDb,
    pipedream: pipedreamClient,
    resolveUserId: resolveIntegrationUserId,
  }));

  registerConversationHistoryRoutes(app, {
    conversations,
    conversationLifecycle,
    conversationRuns,
    contextResolver: conversationContextResolver,
    getOwnerScope: (c) => ({ type: "user", id: requireRequestPrincipal(c).userId }),
  });

  registerHomeUtilityRoutes({
    app, homePath, conversations, canvasService, dispatcher, cronService, cronRuns,
    channelManager, interactionLogger, broadcast, logBestEffortFailure, appRemoval: appGrants.removing,
  });

  registerSystemOperatorRoutes({
    app, homePath, model: config.model, runningVersion, interactionLogger, pushAdapter,
    posthogErrorTracker, ownerTelemetryDistinctId, upgradeBodyLimit, logBestEffortFailure,
  });
  const lifecycleReadGuard = createLifecycleReadGuard();
  registerLifecycleRoutes({ app, readStatus: () => readLifecycleStatus(gatewayLifecycleSources({
    ownerDatabaseConfigured: Boolean(databaseUrl), chatDb: chatRepository?.kysely ?? null,
    bots: botServices ? { routines: Boolean(botServices.routines) } : null,
    terminals: terminalLiveOwnership, backgroundAgents: backgroundAgentRuntime, cron: cronService,
    dispatcher, readGuard: lifecycleReadGuard,
  })) });

  // Spec 101: Hermes dashboard proxy (loopback only, auth-gated)
  const hermesDashboardUrl = process.env.HERMES_DASHBOARD_URL
    ?? "http://127.0.0.1:9119";
  try {
    validateHermesDashboardUrl(hermesDashboardUrl);
  } catch (err) {
    console.error(
      "[hermes-proxy] startup validation failed:",
      err instanceof Error ? err.message : "UnknownError",
    );
    throw err;
  }
  const hermesClient = createHermesDashboardClient({
    baseUrl: hermesDashboardUrl,
    authFilePath: join(homePath, "system/agent-runtime/hermes-dashboard.env"),
  });
  const openClawRpc = createLazyOpenClawRpc(homePath);
  await cleanupStaleIsolatedProviderProcesses();
  const agentRuntimeServices = createAgentRuntimeServices({
    homePath,
    client: hermesClient,
    openClawRpc,
  });
  await agentRuntimeServices.controller.reconcile();
  const genericHarnessModelCatalog = createGenericHarnessModelCatalogReader({
    homePath,
    enabledHarnesses: codingAgentWorkspaceAgents.filter(
      (agent): agent is "pi" | "opencode" => agent === "pi" || agent === "opencode",
    ),
  });
  let matrixOpenAiRuntime: ReturnType<typeof createMatrixOpenAiRuntime> | undefined;
  let matrixAnthropicRuntime: ReturnType<typeof createMatrixAnthropicRuntime> | undefined;
  const appSubscriptionSource = () => terminalRuntimeOwnerId && botServices?.chatgptPlanPeers
    ? { ownerId: terminalRuntimeOwnerId, authority: botServices.chatgptPlanPeers }
    : undefined;
  const aiProviderService = new AiProviderService({
    observationScope: canonicalPhaseDiscovery.observationScope,
    chatGptPlanObservation: createAppAiSubscriptionObservation(appSubscriptionSource),
    matrixOpenAiConnection: async () => terminalRuntimeOwnerId ? matrixOpenAiRuntime?.service?.observe(terminalRuntimeOwnerId) : undefined,
    matrixAnthropicConnection: async () => terminalRuntimeOwnerId ? matrixAnthropicRuntime?.service?.observe(terminalRuntimeOwnerId) : undefined,
    exposeClaudeProfileAccount: true,
    codexNativeKeyReadiness: createCodexNativeKeyReadinessReader({ homePath }),
    nativeHarnessCatalogReader: genericHarnessModelCatalog,
    hermesRuntimeSource: agentRuntimeServices.systemRuntimeSources.hermes,
    openclawRuntimeSource: agentRuntimeServices.source,
    homePath,
    healthProbe: createOwnerAnthropicKeyPreflight({ homePath }),
    fundedCredentialProvider,
    fundedReadinessReader: fundedAiRuntimeConfig && fundedAiFundingSummaryReader
      ? createFundedAiReadinessReader({
        summary: fundedAiFundingSummaryReader,
        routes: createFundedAiRouteReadinessClient(fundedAiRuntimeConfig, fetch, canonicalPhaseDiscovery.routeOptions),
      })
      : undefined,
    driverInventory: createProviderDriverInventoryReader({
      detectAgentInstallations: agentCredentialLauncher.detectAgentInstallations,
      runtimeSource: agentRuntimeServices.source,
    }),
    ...(codexExecutable ? { codexLocalObservation: () => agentCredentialLauncher.observeCodexLocalCredential({
      executable: codexExecutable,
      runtimeHome: homePath,
      codexHome: process.env.CODEX_HOME,
      accessSourceId: "owner_openai_profile",
    }) } : {}),
  });
  const providerLoginCoordinator = createProviderTerminalLoginCoordinator({
    codexExecutable: codexExecutable ?? undefined,
    profileGuard: nativeProviderProfileGuard,
    homePath,
    registry: providerLoginTerminalRegistry,
    enabledHarnesses: codingAgentWorkspaceAgents.filter(
      (agent): agent is "claude" | "codex" => agent === "claude" || agent === "codex",
    ),
  });
  const providerAccountLifecycle = createDefaultProviderCliAccountLifecycleCoordinator({
    profileGuard: nativeProviderProfileGuard,
    homePath,
    enabledHarnesses: codingAgentWorkspaceAgents,
  });
  const providerGenericHarnessCoordinator = createProviderGenericHarnessCoordinator({
    homePath,
    runtimeController: agentRuntimeServices.controller,
    runtimeSource: agentRuntimeServices.source,
    enabledCodingHarnesses: codingAgentWorkspaceAgents.filter(
      (agent): agent is "pi" | "opencode" => agent === "pi" || agent === "opencode",
    ),
  });
  await reconcileProviderRuntimeAtStartup(providerGenericHarnessCoordinator);
  providerSettingsStore = createRuntimeProviderSettings({
    codexExecutable,
    observationScope: canonicalPhaseDiscovery.observationScope,
    homePath,
    codexNativeAccountMetadataReader: nativeCodexRuntime.readAccount,
    prepareNativeCodexRevocation: () => nativeCodexRuntime.admission.prepareRevocation(),
    prepareSharedAiRouteChange: () => gatewayCollaboration?.prepareOwnerAiRouteChange() ?? Promise.resolve(),
    providerSnapshotReader: aiProviderService,
    loginCoordinator: providerLoginCoordinator,
    accountLifecycle: providerAccountLifecycle,
    fundingSummaryReader: fundedAiFundingSummaryReader,
    runtimeCoordinator: providerGenericHarnessCoordinator,
  });
  collaborationProviderSnapshots.attach({
    getSnapshot: (options) => providerSettingsStore!.getCanonicalCollaborationSnapshot(options),
  });
  const appAiRuntime = registerAppAiCapabilities(app, {
    homePath, ownerIds: codingAgentOwnerIds,
    fundedCredentialProvider, fundedAdmission,
    providerSnapshotReader: aiProviderService,
    providerSettingsReader: providerSettingsStore,
    nativeProfileGuard: nativeProviderProfileGuard,
    hermesRuntimeSource: agentRuntimeServices.systemRuntimeSources.hermes,
    chatGptPlanSource: appSubscriptionSource,
  });
  const canonicalExecutableDriverKinds = executableChatDrivers(codingAgentProviders, Boolean(codingAgentThreadStore));
  const chatDriveContext = await registerGatewayProjectDriveRoutes(app, { repository: chatRepository, collaborationReady: gatewayCollaboration !== null });
  const {
    catalog: baseCanonicalChatProviderCatalog, resolveClaudeCredentialLaunch, invalidateNativeLoginCatalog,
  } = createGatewayChatProviderCatalog({
    canRecoverNativeConnection: principal => codingAgentOwnerIds.includes(principal.userId),
    observationScope: canonicalPhaseDiscovery.observationScope,
    homePath,
    codexExecutable,
    fundedCredentialProvider,
    codingProviders: codingAgentProviderRegistry,
    agentRuntimeSource: agentRuntimeServices.source,
    systemRuntimeSources: agentRuntimeServices.systemRuntimeSources,
    aiProviderSource: aiProviderService,
    harnessSettingsSource: providerSettingsStore,
    executableDriverKinds: canonicalExecutableDriverKinds,
    credentialedDriverKinds: ["pi", "opencode"],
    driveContextReady: () => chatDriveContext.service !== null,
  });
  let canonicalChatProviderCatalog = baseCanonicalChatProviderCatalog;
  if (chatRepository && canonicalChatExecutionRoots) {
    // Extraction plan for this 1,000+ line composition entrypoint:
    // specs/536-conversational-bots/plan.md#gateway-entrypoint-extraction.
    // The host starts before the adapters so the bot adapter can bind to it; shared AI
    // registers on it after the orchestrator exists (below).
    scopeRuntimeHost = await startScopeRuntimeHost({
      homePath,
      ...(fundedCredentialProvider ? { fundedCredentialProvider } : {}),
      ...(fundedAdmission ? { fundedAdmission } : {}),
      onFailure: logBestEffortFailure,
    });
    matrixAnthropicRuntime = createMatrixAnthropicRuntime({ app, homePath, ownerId: terminalRuntimeOwnerId ?? null, providerSnapshotReader: aiProviderService,
      profileGuard: nativeProviderProfileGuard, getPrincipal: getOptionalRequestPrincipal,
      supports: { rootChat: Boolean(scopeRuntimeHost?.available), recipeBots: Boolean(scopeRuntimeHost?.available) },
      onSourceChanged: () => botServices?.cancelAnthropicInference?.(),
    });
    matrixOpenAiRuntime = createMatrixOpenAiRuntime({ app, homePath, ownerId: terminalRuntimeOwnerId ?? null, providerSnapshotReader: aiProviderService,
      profileGuard: nativeProviderProfileGuard, getPrincipal: getOptionalRequestPrincipal,
      supports: { rootChat: Boolean(scopeRuntimeHost?.available), recipeBots: Boolean(scopeRuntimeHost?.available) },
      onSourceChanged: () => botServices?.cancelOpenAiInference?.(),
    });
    const chatAgents = new ChatAgentStore({ homePath, db: chatRepository.kysely });
    await chatAgents.bootstrap();
    if (gatewayCollaboration && collaborationConfig?.ownerId) {
      companyBotSetup = createCompanyBotSetup({
        homePath, ownerId: collaborationConfig.ownerId, repository: chatRepository,
        collaboration: gatewayCollaboration, providers: aiProviderService,
        getBots: () => botServices, modelId: process.env.MATRIX_COMPANY_BOT_MODEL?.trim(),
      });
    }
    const routineCliTransport = { binPath: fileURLToPath(new URL("../bin/matrix.mjs", import.meta.resolve("@finnaai/matrix"))),
      endpoint: `http://127.0.0.1:${port}/api/routine-cli/execute` };
    try {
      chatUsageRuntime = await startChatUsageAnalytics({ db: chatRepository.kysely,
        ownerId: terminalRuntimeOwnerId ?? null, fundedConfig: fundedAiRuntimeConfig, fundedCredentialProvider });
    } catch (error: unknown) {
      console.warn("[chat-usage] startup unavailable", error instanceof Error ? error.name : "UnknownError");
    }
    botServices = await startBots({
      mailboxMembership: gatewayCollaboration?.organizationPrecondition,
      gmailChat,
      ...(chatUsageRuntime ? { chatAnalytics: chatUsageRuntime.classifier } : {}),
      routineCliTransport,
      googlePilot, googleCopies: ownerDatabaseServices?.googleCopies, qualifiedFundedConfig: fundedAiRuntimeConfig,
      executionAdmissionFence, pendingExecutionCount: () => canonicalChatOrchestrator?.pendingCount ?? 0,
      toolOutputKey, homePath, repository: chatRepository, agents: chatAgents, executionRoots: canonicalChatExecutionRoots,
      ...(sharedBrowserRuntime ? { sharedBrowser: sharedBrowserRuntime.broker } : {}),
      ...(internalPlatformUrl && internalPlatformToken && internalHandle && process.env.MATRIX_MACHINE_ID && process.env.MATRIX_RUNTIME_SLOT
        ? { routineActionPlatform: { platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle,
          machineId: process.env.MATRIX_MACHINE_ID, runtimeSlot: process.env.MATRIX_RUNTIME_SLOT } } : {}),
      runtimeOwnerId: terminalRuntimeOwnerId, computerId: internalHandle, nativeProfileGuard: nativeProviderProfileGuard,
      configuredOwnerIds: [process.env.MATRIX_USER_ID, process.env.MATRIX_CLERK_USER_ID].filter((ownerId): ownerId is string => Boolean(ownerId)),
      providers: aiProviderService,
      ...(matrixOpenAiRuntime.service ? { matrixOpenAi: matrixOpenAiRuntime.service } : {}),
      ...(matrixAnthropicRuntime.service ? { matrixAnthropic: matrixAnthropicRuntime.service } : {}),
      ...(jevInboxRuntime ? { jev: jevInboxRuntime.botWorkflow } : {}),
      managedMcp: managedPiMcpDependencies({ env: process.env, platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle,
        ownerId: process.env.MATRIX_USER_ID, clerkOwnerId: process.env.MATRIX_CLERK_USER_ID }),
      ...(companyBotSetup ? { group: companyBotSetup } : {}),
      ...(internalIntegrationBaseUrl && internalPlatformToken
        ? { integrations: createPlatformIntegrationTransport({ baseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken }) }
        : integrationRoutes ? { integrations: createLocalIntegrationTransport(integrationRoutes) } : {}),
      ...(scopeRuntimeHost ? { host: scopeRuntimeHost } : {}),
      ...(fundedCredentialProvider ? { fundedCredentialProvider } : {}),
      ...(fundedAdmission ? { fundedAdmission } : {}),
    });
    if (!botServices && chatUsageRuntime) {
      await chatUsageRuntime.classifier.close();
      chatUsageRuntime = undefined;
    }
    canonicalChatProviderCatalog = composePhaseCatalog(baseCanonicalChatProviderCatalog, canonicalPhaseDiscovery.canonical, base => {
      const sourceCatalog = matrixAnthropicRuntime?.service
        ? withMatrixAnthropicProviderInstances(base, aiProviderService,
          () => Boolean(botServices?.managedAdapter && scopeRuntimeHost?.available), terminalRuntimeOwnerId ?? null) : base;
      const apiCatalog = matrixOpenAiRuntime?.service ? withMatrixOpenAiProviderInstances(sourceCatalog, aiProviderService,
        () => Boolean(botServices?.managedAdapter && scopeRuntimeHost?.available), terminalRuntimeOwnerId ?? null) : sourceCatalog;
      return botServices?.chatgptPlanPeers
        ? withChatGptPlanProviderInstance(apiCatalog, botServices.chatgptPlanPeers,
          () => Boolean(botServices?.managedAdapter && scopeRuntimeHost?.available)) : apiCatalog;
    });
    const chatAdapters = createGatewayChatAdapters({
      initial: { homePath, dispatcher, toolOutputKey, rpc: openClawRpc,
        ...(botServices?.routineCli ? { routineCli: { runtime: botServices.routineCli, ...routineCliTransport } } : {}),
        ...(jevInboxRuntime ? { jev: jevInboxRuntime.launch } : {}),
        ...(sharedBrowserRuntime ? { sharedBrowser: sharedBrowserRuntime.broker } : {}), gatewayPort: port },
      providers: codingAgentProviders, threads: codingAgentThreadStore,
      claude: { resolveCredentialLaunch: resolveClaudeCredentialLaunch, matrixMcpCapabilityIssuer: matrixMcpCapabilities, gmailChatRoutes: gmailChat.routes, gmailChatContinuation: gmailChat,
        ...(previewDriveClient ? { previewDriveClient } : {}) },
      ...(internalPlatformUrl && internalPlatformToken && internalHandle
        ? { customMcpApproval: { platformUrl: internalPlatformUrl, token: internalPlatformToken, handle: internalHandle } } : {}),
      botAdapter: botServices?.adapter, managedBotAdapter: botServices?.managedAdapter,
    });
    nativeClaudeChatRuntime = chatAdapters.nativeClaude;
    if (botServices?.managedAdapter) canonicalExecutableDriverKinds.push("matrix_pi");
    canonicalChatRuntime = await createCanonicalChatRuntime({
      homePath, browserApprovals: supervisedBrowserRuntime?.control, routineActions: botServices?.routineCli,
      beforeRoutineCreationAdmission: botServices?.beforeRoutineCreationAdmission, harnessSettings: providerSettingsStore,
      executionAdmissionFence, ...(chatSeams ? { ephemeralContext: chatSeams.ephemeralContext } : {}),
      ...(chatDriveContext.service ? {drives:chatDriveContext.service} : {}),
      assertChatReferenceAllowed: chatDriveContext.assertChatReferenceAllowed,
      repository: chatRepository,
      catalog: botServices?.adapter ? withBotProviderInstance(canonicalChatProviderCatalog) : canonicalChatProviderCatalog,
      agents: chatAgents,
      ...(botServices ? { botChats: botServices.botChats } : {}),
      adapters: new CanonicalChatProviderRegistry(chatAdapters.adapters.map(adapter => withAsyncChatInput(adapter))),
      executionRoots: canonicalChatExecutionRoots,
      ...(canonicalChatCollaborationGuard ? { collaborationGuard: canonicalChatCollaborationGuard } : {}),
      ...(gatewayCollaboration ? {
        onSharedEvent: (scopeId: string) => gatewayCollaboration!.eventRegistry.broadcastScope(scopeId),
      } : {}),
      onAiGeneration: recordAiGeneration,
      ...(previewDriveWiring.beforeDispatch ? { beforePreviewDispatch: previewDriveWiring.beforeDispatch } : {}),
      ...(process.env.MATRIX_PREVIEW_RUNTIME !== "true" && botServices?.routineCli
        ? { beforeRoutineFullAccessDispatch: botServices.routineCli.beforeRoutineFullAccessDispatch } : {}),
      ...(jevInboxRuntime ? { admitJevWorkflow: (owner, agent) => jevInboxRuntime.admit(owner.ownerId, agent) } : {}),
    });
    botServices?.routineCli?.bindCanonical(canonicalChatRuntime.orchestrator);
    canonicalChatOrchestrator = canonicalChatRuntime.orchestrator;
    nativeClaudeChatRuntime?.bind(() => canonicalChatOrchestrator);
    botServices?.startConnectionReconciler(createBotContinuationAdmitter({ repository: chatRepository, orchestrator: canonicalChatOrchestrator }, "approval"));
    await botServices?.routines?.start({repository:chatRepository,orchestrator:canonicalChatOrchestrator});
    backgroundChatProjection.setReconciler(ownerId => canonicalChatOrchestrator?.reconcileActiveRuns({ type: "personal", ownerId }) ?? Promise.resolve());
    // Shared AI marks runs the previous process lost (gateway_restart) before the
    // owner reconcile loop below finishes them; the reverse order loses attribution.
    // S07: this layer has no execution-root resolver, so no `sandboxManifests` source is passed
    // and shared AI reports no eligibility instead of offering runs that would fail at launch.
    // S09 supplies the resolver; a shared run never falls back to an unsandboxed profile.
    await enableOwnerSharedAi({
      gatewayCollaboration,
      input: {
        ...(scopeRuntimeHost ? { host: scopeRuntimeHost } : {}),
        orchestrator: canonicalChatOrchestrator,
        homePath,
        providerCatalog: canonicalChatProviderCatalog,
        codingProviders: codingAgentProviderRegistry,
        ...(companyBotSetup ? { matrixBot: companyBotSetup.matrixBot } : {}),
        // S09: the canonical resolver is the S07 sandbox manifest source; without it
        // shared AI reports no eligibility instead of launching unmounted runs.
        ...(canonicalChatExecutionRoots ? { executionRoots: canonicalChatExecutionRoots } : {}),
        ...(fundedCredentialProvider ? { fundedCredentialProvider } : {}),
        ...(fundedAdmission ? { fundedAdmission } : {}),
      },
    });
    for (const ownerId of new Set(codingAgentOwnerIds)) {
      await canonicalChatOrchestrator.reconcileActiveRuns({ type: "personal", ownerId });
    }
    if (nativeClaudeChatRuntime) {
      const collaborationGuard = canonicalChatCollaborationGuard;
      nativeClaudeRecovery = {
        runtime: nativeClaudeChatRuntime, configuredOwnerIds: codingAgentOwnerIds,
        repository: chatRepository, credentialKey: toolOutputKey,
        catalog: canonicalChatProviderCatalog, executionRoots: canonicalChatExecutionRoots,
        assertPersonalExecutionAllowed: collaborationGuard
          ? (owner, chatId) => collaborationGuard.assertPersonalExecutionAllowed(owner, chatId) : undefined,
      };
    }
    if (codingAgentThreadStore && codingAgentWorkspaceRuntime && codexEventBridge) {
      const repository = chatRepository;
      const bridge = codexEventBridge;
      const uid = process.getuid?.();
      chatIdleReaper = createChatIdleReaper({
        sessions: codingAgentWorkspaceRuntime,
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
  const terminalLaunchRuntime = await createTerminalLaunchRuntime({ homePath, runtime: terminalWorkspaceRuntime, credentials: terminalTabCredentials,
    ownerIds: terminalRuntimeOwnerIds, computerId: internalHandle ?? "",
    ...(botServices?.routineCli && chatRepository ? { routines: { runtime: botServices.routineCli, ownerDb: chatRepository.kysely,
      binPath: fileURLToPath(new URL("../bin/matrix.mjs", import.meta.resolve("@finnaai/matrix"))),
      endpoint: `http://127.0.0.1:${port}/api/routine-cli/execute` } } : {}),
  });
  retireTerminalRoutineSource = terminalLaunchRuntime.admission.fence;
  preparedTerminalLaunch = input => terminalLaunchRuntime.admission.launchPrepared(input);
  const { shellRouteDeps, terminalWorkspaceProjectAdmission,
    chatBoundWorkspaceRouteDeps, systemActivityCandidates } = registerShellTerminalRoutes({
    app, homePath, terminalWorkspaceRuntime, terminalRuntimeOwnerIds, managedLaunch: terminalLaunchRuntime.admission, terminalAgentServices: terminalAgents,
    terminalWindowLayoutStore, shellPreferencesStore, chatRepository,
    canonicalChatExecutionRoots, gatewayCollaboration, herdrSessions, ownerKysely: kyselyInstance,
    resolveFolderProject: codingAgentProjectManager.ensureFolderProject,
    notifyOwner: broadcastToOwner,
  });

  herdrViewers = registerTerminalSockets({
    app, upgradeWebSocket, homePath, terminalWorkspaceRuntime, terminalLiveOwnership, workspaceSessionRuntimeBridge,
    terminalRuntimeOwnerIds, chatRepository, terminalWorkspaceProjectAdmission, terminalAgents, herdrSessions, appOs, nodeWebSocket,
    captureTerminalEvent, getPrincipal: requireRequestPrincipal,
    logBestEffortFailure, logUnexpectedJsonParseFailure, logUnexpectedWsSendFailure,
  });

  slackRuntime = await startOwnerSlack({
    app, ownerId: process.env.MATRIX_USER_ID?.trim(), token: internalPlatformToken,
    platformUrl: internalPlatformUrl, handle: internalHandle, repository: chatRepository,
    orchestrator: canonicalChatOrchestrator, executionRoots: canonicalChatExecutionRoots,
    collaboration: gatewayCollaboration, bots: botServices,
  });
  // Bind deletion and run tombstone recovery only after Chat dependencies are ready.
  const workspaceStartupRecoveryController = await registerWorkspaceLifecycle({
    app, shellRoutes: createShellRoutes(shellRouteDeps), chatRepository,
    orchestrator: canonicalChatOrchestrator, collaboration: gatewayCollaboration,
    workspace: {
      projectManager: codingAgentProjectManager, folderRuntimeOwnerId: terminalRuntimeOwnerId,
      agentSessionManager: codingAgentSessionManager,
      sessionOrchestrator: codingAgentWorkspaceRuntime,
      startSession: nativeCodexRuntime.startSession,
      beforeProjectSessionRemove: nativeCodexRuntime.beforeProjectSessionRemove,
      homePath, backgroundRuntime: backgroundAgentRuntime, terminalRuntime: terminalWorkspaceRuntime,
      agentLauncher: agentCredentialLauncher, terminalHermesStatus: terminalLaunchRuntime.hermesStatus, sessionRuntimeBridge: workspaceSessionRuntimeBridge,
      eventStore: workspaceEventStore, eventPublisher: workspaceEventPublisher,
      reviewStore, codingAgentThreadStore,
      getOwnerScope: (c) => ({ type: "user", id: requireRequestPrincipal(c).userId }),
      ...(gatewayCollaboration ? { projectOperationAdmission: gatewayCollaboration.projectOperationAdmission } : {}),
      ...chatBoundWorkspaceRouteDeps,
    },
    recovery: {
      beforeProjectSessionRemove: nativeCodexRuntime.beforeProjectSessionRemove,
      homePath,
      backgroundRuntime: backgroundAgentRuntime,
      eventPublisher: workspaceEventPublisher,
      codingAgentThreadStore,
    },
  });

  registerProjectTaskRoutes({ app, homePath, repository: ownerDatabaseServices?.projectTaskRepository ?? null, projectManager: codingAgentProjectManager,
    eventPublisher: workspaceEventPublisher, collaboration: gatewayCollaboration, sendPush: (reply) => channelManager.send(reply), worktreeManager: codingAgentWorktreeManager,
    chatRepository, chatOrchestrator: canonicalChatOrchestrator, chatExecutionRoots: canonicalChatExecutionRoots,
    // The catalog chat admission uses, so a task's first turn picks modes its agent supports.
    chatCatalog: botServices?.adapter ? withBotProviderInstance(canonicalChatProviderCatalog) : canonicalChatProviderCatalog,
    terminalRuntime: terminalWorkspaceRuntime, legacySessions: codingAgentSessionManager, assignedTasks: { ownerIds: terminalRuntimeOwnerIds, integrations: internalIntegrationBaseUrl && internalPlatformToken ? createPlatformIntegrationTransport({ baseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken }) : integrationRoutes ? createLocalIntegrationTransport(integrationRoutes) : null } });
  if (!providerSettingsStore) throw new Error("Provider settings are unavailable");
  const githubSettingsStore = providerSettingsStore;
  const githubDeveloperSetup = registerGithubDeveloperSetup({
    app, homePath,
    ownerId: terminalRuntimeOwnerId ?? (!process.env.MATRIX_AUTH_TOKEN && process.env.NODE_ENV !== "production" ? "default" : null),
    getPrincipal: getOptionalRequestPrincipal,
    canWrite: async signal => (await githubSettingsStore.getSnapshot({
      refresh: true, signal, suppressFundedProbes: true,
    })).access.mode === "writable",
    checkReady: async () => (await codingAgentProjectManager.getGithubStatus()).ready,
  });
  const workflowStore = createProviderTerminalLoginHandoff(providerSettingsStore, providerLoginTerminalRegistry.resolveTerminalRef, providerLoginCoordinator.resolveTerminalIdentity);
  matrixAnthropicRuntime ??= createMatrixAnthropicRuntime({ app, homePath, ownerId: terminalRuntimeOwnerId ?? null, providerSnapshotReader: aiProviderService,
    profileGuard: nativeProviderProfileGuard, getPrincipal: getOptionalRequestPrincipal,
    supports: { rootChat: false, recipeBots: false },
  });
  matrixOpenAiRuntime ??= createMatrixOpenAiRuntime({ app, homePath, ownerId: terminalRuntimeOwnerId ?? null, providerSnapshotReader: aiProviderService,
    profileGuard: nativeProviderProfileGuard, getPrincipal: getOptionalRequestPrincipal, supports: { rootChat: false, recipeBots: false },
  });
  const providerWorkflowLifecycle = await createNativeProviderWorkflowRuntime({
    app, homePath, store: workflowStore, terminal: terminalWorkspaceRuntime, profileGuard: nativeProviderProfileGuard,
    ownerId: terminalRuntimeOwnerId ?? (!process.env.MATRIX_AUTH_TOKEN && process.env.NODE_ENV !== "production" ? "default" : null),
    getPrincipal: getOptionalRequestPrincipal,
    inventory: () => aiProviderService.getSnapshot(),
    invalidateNativeLoginCatalog,
  });
  const lookupJevGmailAccounts = createJevGmailAccountLookup({ db: platformDb,
    internalBaseUrl: internalIntegrationBaseUrl, machineToken: internalPlatformToken });
  const localChatImportLifecycle = registerCollaborationChatRoutes({
    homePath, fundedCredentialProvider, browserApprovals: supervisedBrowserRuntime?.control,
    ownerDb: kyselyInstance, harnessDiscoveryEnabled: () => publicApiGate.isEnabled("studio_v2_lifecycle"),
    app, upgradeWebSocket, canonicalChatEventStream, chatRepository, gatewayCollaboration,
    syncR2, runtimeOwnerId: terminalRuntimeOwnerId, runtimeSlot: process.env.MATRIX_RUNTIME_SLOT,
    resolveFolderProject: codingAgentProjectManager.ensureFolderProject,
    credentialKey: toolOutputKey, runtimeOwnerIds: terminalRuntimeOwnerIds,
    collaborationFailClosedReason, canonicalChatOrchestrator, canonicalChatExecutionRoots, listProjectSetupMcpServices: customMcp.listProjectSetupMcpServices,
    canonicalChatCollaborationGuard, projectOwnerToolOutput, canonicalChatRuntime,
    canonicalChatProviderCatalog, aiProviderService, botServices, chatUsage: chatUsageRuntime,
    providerSettingsStore: createProviderTerminalLoginHandoff(providerSettingsStore, providerLoginTerminalRegistry.resolveTerminalRef, providerLoginCoordinator.resolveTerminalIdentity),
    listGmailAccounts: (ownerId) => withCapabilityLookupTimeout(() => lookupJevGmailAccounts(ownerId)),
  });

  // T978-T979: Settings API routes
  const settingsRoutes = createSettingsRoutes({
    homePath,
    nativeProviderProfileGuard,
    channelManager,
    agentRuntimeSource: agentRuntimeServices.source,
    agentRuntimeController: agentRuntimeServices.controller,
    aiProviderService,
  });
  const sources = createOwnerUsageSources({ db: kyselyInstance, owner: terminalRuntimeOwnerId, home: homePath,
    historyEnabled: process.env.MATRIX_AI_USAGE_HISTORY === "true", funding: fundedAiRuntimeConfig });
  const { usageHistory } = sources;
  registerSettingsRoutes({
    app, homePath, settingsRoutes, botServices, runtimeOwnerId: terminalRuntimeOwnerId, ...sources,
    getStartedEnabled: process.env.MATRIX_GET_STARTED_ENABLED === "true",
    getOwnerId: (c) => getOptionalRequestPrincipal(c)?.userId ?? null,
    osViewState: osViewStateRepository ? {
      repository: osViewStateRepository,
      getOwnerId: (c) => requireRequestPrincipal(c).userId,
      onChanged: (ownerId, state) => broadcastToOwner(ownerId, { type: "os-view:changed", revision: state.revision, updatedAt: state.updatedAt }),
    } : null,
  });
  const studioV2 = await startStudioV2({ app, upgradeWebSocket, env: process.env, homePath, kysely: kyselyInstance, chatKysely: chatRepository?.kysely ?? null, ownerKysely: ownerDatabaseServices?.kyselyInstance ?? null, ownerId: terminalRuntimeOwnerId, ownerIds: terminalRuntimeOwnerIds, browserAgentTabs: browserLab.agentTabs, handle: internalHandle, requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal, broadcastToOwner, watcher, osViewState: osViewStateRepository, botServices,
    admitBotContinuation: botServices && chatRepository && canonicalChatOrchestrator
      ? createBotContinuationAdmitter({ repository: chatRepository, orchestrator: canonicalChatOrchestrator })
      : undefined,
    appAiRoutes: appAiRuntime.routeRuntime, chatAccountSwitch: canonicalChatRuntime?.accountSwitch ?? null,
    readApiPublicKey: publicApiGate.apiPublicKey,
    readFleetAccounts: bindFleetAccounts(terminalRuntimeOwnerId, process.env.MATRIX_RUNTIME_SLOT ?? "primary", kyselyInstance,
      providerSettingsStore, () => publicApiGate.isEnabled("studio_v2_lifecycle")),
    managedCredit: bindFleetCredit(fundedAiRuntimeConfig, process.env.MATRIX_RUNTIME_SLOT ?? "primary", providerSettingsStore),
    organizationPrecondition: gatewayCollaboration?.organizationPrecondition, pushAdapter, fundedCredentialProvider, terminalAgents, officeDocuments, homeMirrorReadiness, usageHistory, aiProviders: aiProviderService, captureProductEvent: captureGatewayProductEvent },
    (message, moduleId, error) => logBestEffortFailure(`${message}: ${moduleId}`, error));
  app.route("/api/hermes", createHermesRoutes({ client: hermesClient }));

  registerGatewayMessagingRoutes(app, messagingRepository);

  registerCanvasGatewayRoutes({
    app, upgradeWebSocket, canvasService, canvasSubscriptionHub,
    gatewayCollaboration, logUnexpectedWsSendFailure,
  });

  const socialRoutes = await registerGatewaySyncAndSocialRoutes({
    app, appDb, homePath, queryEngine, syncDeps,
    getHomeMirrorStatus: () => homeMirrorReadiness.getStatus(),
  });

  await registerOperationalRoutes({
    app, homePath, runningVersion, queryEngine, pluginRegistry,
    getLoadedPlugins: () => loadedPlugins, cronService, channelManager,
    upgradeBodyLimit, logUnexpectedJsonParseFailure,
  });

  loadedPlugins = await startGatewayPlugins({ app, homePath, pluginsConfig, pluginRegistry, hookRunner, port });

  const server = serve({ fetch: app.fetch, hostname: process.env.MATRIX_BIND_HOST, port });
  configureEdgeRequestDeadlines(server);
  injectWebSocket(server);
  if (nativeClaudeRecovery) server.once("listening", () => {
    if (!nativeClaudeRecovery) return;
    void startGatewayClaudeNativeRecovery(nativeClaudeRecovery).catch((error: unknown) => {
      logBestEffortFailure("Claude native recovery startup failed", error);
    });
  });
  const chatAttachmentCleanup = createChatAttachmentCleanupLifecycle({
    homePath,
    onError: (error) => logBestEffortFailure("Temporary Chat attachment cleanup failed", error),
  });
  void chatAttachmentCleanup.runNow().catch((error: unknown) => {
    logBestEffortFailure("Initial temporary Chat attachment cleanup failed", error);
  });
  const terminalPasteAssetCleanup = startTerminalPasteAssetCleanup({
    homePath,
    onFailure: logBestEffortFailure,
  });

  return {
    app,
    server,
    dispatcher,
    watcher,
    heartbeat,
    watchdog,
    channelManager,
    cronService,
    proactiveHeartbeat,
    pluginRegistry,
    hookRunner,
    async close(options: { drainForRestart?: boolean } = {}) {
      if (options.drainForRestart) {
        codingAgentThreadStore?.beginRestartDrain();
        await managedFeatureRestart.drain();
      }
      terminalTabCredentials.close();
      nativeClaudeRecovery = undefined;
      nativeClaudeChatRuntime?.beginShutdown();
      await managedFeatureRestart.close();
      await githubDeveloperSetup.close();
      await studioV2.close();
      privateNetwork.close();
      await jevInboxRuntime?.close();
      chatDriveContext.close();
      matrixMcpCapabilities.close();
      workspaceStartupRecoveryController.close();
      await terminalPasteAssetCleanup.close();
      await chatIdleReaper?.close().catch((error: unknown) => {
        logBestEffortFailure("Chat idle runtime reconciliation shutdown failed", error);
      });
      chatIdleReaper = null;
      chatAttachmentCleanup.close();
      await chatAttachmentCleanup.waitForIdle().catch((error: unknown) => {
        logBestEffortFailure("Temporary Chat attachment cleanup shutdown failed", error);
      });

      // T939: Fire gateway_stop hook
      await hookRunner.fireVoidHook("gateway_stop", {}).catch((err: unknown) => {
        logBestEffortFailure("gateway_stop hook failed", err);
      });

      // T945: Stop services in reverse order
      const services = pluginRegistry.getServices();
      for (let i = services.length - 1; i >= 0; i--) {
        try {
          await services[i].stop();
        } catch (err: unknown) {
          logBestEffortFailure(
            `Failed to stop plugin service ${services[i].pluginId}/${services[i].name}`,
            err,
          );
        }
      }

      await usageHistory?.dispose();
      heartbeat.stop();
      watchdog.stop();
      proactiveHeartbeat.stop();
      stopCron();
      await localChatImportLifecycle.close();
      await closeAppAiCapabilities(appAiRuntime, (error) => {
        logBestEffortFailure("App AI adapter shutdown failed", error);
      });
      await matrixOpenAiRuntime.close();
      await matrixAnthropicRuntime.close();
      await providerWorkflowLifecycle.close();
      await backgroundChatProjection.close();
      await slackRuntime?.close();
      slackRuntime = undefined;
      await canonicalChatOrchestrator?.close();
      canonicalChatOrchestrator = null;
      await canonicalChatRuntime?.closeMemoryUsage();
      chatSeams?.close();
      const [nativeClose, officeClose] = await Promise.allSettled([Promise.resolve().then(() => nativeClaudeChatRuntime?.close()), officeDocuments.close()]);
      if (officeClose.status === "rejected") logBestEffortFailure("Office documents shutdown failed", officeClose.reason);
      nativeClaudeChatRuntime = null;
      await terminalLaunchRuntime.close();
      await botServices?.close();
      botServices = undefined;
      await sharedBrowserRuntime?.close();
      await supervisedBrowserRuntime?.close();
      companyBotSetup?.close();
      await canonicalChatRuntime?.agents.close();
      canonicalChatRuntime = null;
      await gatewayCollaboration?.shutdown();
      // After collaboration unregisters, so no shared run loses its broker mid-shutdown.
      await scopeRuntimeHost?.close();
      gatewayCollaboration = null;
      await backgroundAgentRuntime.close();
      await codingAgentWorkspaceRuntime?.close();
      codingAgentWorkspaceRuntime = null;
      workspaceSessionRuntimeBridge.close();
      // Herdr viewers, terminal event subscribers and waiters, then herdr-core, before the runtime client goes.
      herdrViewers?.drain();
      browserView.close();
      await publicApi.close();
      await appOs.close();
      await terminalAgentServices?.close();
      await herdrSessions?.close();
      await localTerminalAgentToken?.close();
      terminalLiveOwnership.close();
      await agentRuntimeServices.controller.close();
      aiProviderService.close();
      fundedAdmission?.close();
      fundedCredentialProvider?.close();
      await jevRuntime?.cleanup.close();
      await codingAgentTurnLifecycle.shutdown();
      await codexEventBridge?.shutdown();
      codingAgentThreadStream?.shutdown();
      await closeChannels();
      await notificationPresence.close();
      codingAgentSessionStopReconciler.dispose();
      drainReconnectableAbortEntries(reconnectableAbortControllers);
      if (canvasCleanupTimer) clearInterval(canvasCleanupTimer);
      await ownerDatabaseServices?.backgroundRepairs?.stop();
      canvasSubscriptionHub?.close();
      systemActivityCandidates.clear();
      await channelManager.stop();
      browserLab.close();
      customMcp.stop();
      await processManager.shutdownAll();
      await forwardTunnelHub.close();
      await watcher.close();
      await homeMirrorLifecycle.mirror?.stop();
      await homeMirrorLifecycle.startup?.catch((err: unknown) => {
        logBestEffortFailure("Home mirror startup failed during shutdown", err);
      });
      syncR2?.destroy();
      if (canonicalChatEventStream && chatRepository) {
        const repository = chatRepository;
        await closeCanonicalChatEventLifecycle({
          stream: canonicalChatEventStream,
          releaseRepository: () => repository.release(),
        });
      } else {
        await chatRepository?.release();
      }
      canonicalChatEventStream = null;
      chatRepository = null;
      await canvasRepository?.destroy();
      await socialRoutes?.shutdownPostHog();
      await appDb?.destroy();
      await platformDb?.destroy();
      await posthogErrorTracker.shutdown();
      server.close();
      if (nativeClose.status === "rejected") throw nativeClose.reason;
    },
  };
}
