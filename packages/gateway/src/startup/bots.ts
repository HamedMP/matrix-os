import { canProposeBotSettings } from "../chat/bot-settings-authority.js";
import { createBotSelectedChatReader } from "../chat/bot-selected-chat.js";
import { createSlackAgentRouteLane } from "./slack-agent-route-lane.js";
import { createSlackPilotReviewRules, type SlackPilotReviewRules } from "../slack/pilot-review-rules.js";
import { withSlackPilotReviewGrants } from "./slack-pilot-review-grants.js";
import { createSlackWorkspaceRouteResolver } from "../slack/agent-routes.js";
import type { SlackBotPlatform } from "./slack-platform.js";
import { retireRevokedSlackJobs } from "../slack/rule-revocation.js";
import { createSlackRuleTools, type SlackRuleTools } from "../slack/rule-tools.js";
import { createEnrolledSlackReadSource, type EnrolledSlackReadSource } from "../slack/enrolled-read-source.js";
import { createSlackMentionSummaries, type SlackMentionSummaries } from "../slack/mention-summary.js";
import { bootstrapCollaborationDatabase } from "../collaboration/database.js";
import { createHarnessTranscriptSessions } from '../google-data/provenance/harness-transcript-sessions.js';
import { CLAUDE_GMAIL_HARNESS_ID } from '../chat/claude-gmail-route.js';
import { claudeTranscriptCopy } from '../google-data/provenance/harness-transcript-copies.js';
import { createRoutineOriginStartup, type RoutineOriginStartup } from "./routine-origin.js";
import { createRoutineCliRuntime, type RoutineCliRuntime } from "../bots/routine-cli-runtime.js";
import { createRoutineCliDestinationService } from "../bots/routine-cli-destination-service.js";
import { createRoutineDirectChatContexts } from "../bots/routine-direct-chat-contexts.js";
import {createBotRoutineApprovals} from "../bots/routine-approval.js";
import {createBotRoutineExecution,type BotRoutineExecution} from "../bots/routine-execution.js";
import {BotStateError} from "../bots/repositories/shared.js";
import { createGooglePurgeDeliveryPoller } from '../google-data/purge-delivery/poller.js';
import { createGooglePilotCopyLifecycle, type GooglePilotPurgeCommand, type GooglePilotPurgeReceipt } from './google-pilot-copy-lifecycle.js';
import type { ExecutionAdmissionFence } from '../execution-admission-fence.js';
import { createGooglePilotArtifactAdmission } from './google-pilot-artifact-admission.js';
import { createGoogleContextAdmission } from './google-context-admission.js';
import type { GooglePilotStorage } from './google-pilot-storage.js';
import type { GoogleDataPilotConfig } from '../google-data/runtime/pilot-config.js';
import { createGoogleQualifiedCredentialManager } from '../google-data/managed/credential-manager.js';
import type { FundedAiRuntimeConfig } from '../funded-ai-credential-manager.js';
import { createBotInputHistoryReader } from "../bots/historical-input.js";
import { createPrivateSlackThreadContext, type PrivateSlackThreadContext } from "../slack/private-thread-context.js";
import { createDevPilotEnrollmentReader, createPilotChannelReader, createSlackOwnerClient } from "./slack-owner-client.js";
import { createSharedAttachmentSource } from "../bots/shared-integration-attachment.js";
import { createGoogleBrokerRuntime } from './google-data.js';
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getGithubDeveloperStatus } from "../github-developer-status.js";
import { createGithubDeveloperReviewClient } from "../bots/github-developer-review.js";
import { createGithubDeveloperService } from "../bots/github-developer-service.js";
import { createBotGithubDeveloperTools } from "../bots/github-developer-tools.js";
import { parseIsolatedChatEnvelope } from "@matrix-os/contracts";
import { readReleaseInfo } from "../system-info.js";
import { createIsolatedChatAuthority } from "../chat/isolated-chat-envelope.js";
import { createBotSourceRevalidator } from "../bots/source-revalidation.js";
import { createBotProcedureResolver } from "../bots/custom-procedure.js";
import { createChatAgentRecipeResolver, discoverChatAgentRecipeSkillsRoot } from "../chat/agent-recipe.js";
import { listServices } from "../integrations/registry.js";
import { createBotCreationSelectionValidator } from "../bots/creation-selection.js";
import { createChatGptPlanPeers, type ChatGptPlanPeers } from '../bots/chatgpt-plan-peers.js';
import { createCustomBotChats } from "../bots/custom-direct-chat.js";
import { createBotJevTools, type JevBotWorkflowDependencies } from "../bots/jev-tools.js";
import { createBotGrantsRepository } from "../bots/repositories/grants.js";
import { createManagedPiOwnerTools } from "../chat/managed-pi-owner-tools.js";
import { createManagedPiAdmission } from "../chat/managed-pi-admission.js";
import { createManagedPiRuntime } from "../chat/managed-pi-runtime.js";
import { createManagedPiSessionsRepository } from "../chat/managed-pi-sessions.js";
import { createManagedPiCheckpointsRepository } from "../chat/managed-pi-checkpoints.js";
import { isManagedPiBinding, type PiRuntimeBinding } from "../bots/runtime-registry.js";
/**
 * Starts recipe bot services on the owner database the chat repository owns
 * (spec 536, technical-design "Integration Wiring and Startup"):
 *
 * 1. Bot migrations; without them bots stay unavailable (routes answer 503)
 *    and the rest of the gateway keeps running.
 * 2. Creation and its reconciliation.
 * 3. When the scope runtime is available: the bot registry, the bot broker
 *    registered on the host, the task orchestrator, and the `matrix_bot`
 *    chat adapter. Tool checkpoints a previous process left `dispatched`
 *    become `effect_unknown` before any run starts; nothing is replayed.
 *
 * Closing stops reconciliation, unregisters the broker, and ends in-flight
 * model calls. The database stays with its owner.
 */
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import type { ChatAgentStore } from "../chat/agent-store.js";
import type { BotChatLookup } from "../chat/agent-context.js";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import type { CanonicalChatProviderAdapter } from "../chat/provider-adapter.js";
import type { ChatRepository } from "../chat/repository.js";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import type { ScopeRuntimeHost } from "../scope-runtime-host/index.js";
import { createPrivateBotAdmission } from "../bots/admission.js";
import { BotBrokerActionError, createBotBrokerActions, registerBotBroker, type BotToolDispatcher } from "../bots/broker-actions.js";
import { createRabbitActionGate, createRabbitPauseCheck } from "../rabbits/action-gate.js";
import { createRabbitActionPolicy, createRabbitPauseHold, createRabbitPauseReader } from "../rabbits/action-policy.js";
import { envRabbitFeatureGate } from "../rabbits/feature-gate.js";
import { RabbitProfileRepository } from "../rabbits/profile-repository.js";
import { createRabbitInstructionAdmission, type RabbitInstructionAdmission } from "../rabbits/profile-service.js";
import { createMatrixBotChatProviderAdapter, type BotChatState } from "../bots/chat-adapter.js";
import { bootstrapBotDatabase } from "../bots/database.js";
import { createBotInstantiation, ensureBotWorkspace, ownerBotExecutor, type BotInstantiation } from "../bots/instantiation.js";
import { createManagedCustomRecovery, type ManagedCustomRecovery } from "../bots/managed-custom-recovery.js";
import { createBotRecipeCatalog, type BotRecipeCatalog } from "../bots/recipe-catalog.js";
import { createBotOperationReconciler } from "../bots/reconciliation.js";
import { createBotBindingsRepository } from "../bots/repositories/bindings.js";
import { createBotCheckpointsRepository } from "../bots/repositories/checkpoints.js";
import { createBotOperationsRepository } from "../bots/repositories/operations.js";
import { createBotSessionsRepository } from "../bots/repositories/sessions.js";
import { createBotTasksRepository } from "../bots/repositories/tasks.js";
import { createBotAccessHandlers } from "../bots/access-handlers.js";
import { createBotAuthority, type BotAuthority } from "../bots/authority.js";
import { createBotConnections, type BotConnections } from "../bots/connections.js";
import type { BotContinuationAdmitter } from "../bots/continuations.js";
import { createBotStateTransactions } from "../bots/events.js";
import { createBotGrantService, type BotGrantService } from "../bots/grants-service.js";
import { createBotResourceGrantService, type BotResourceGrantService } from "../bots/resource-grant-service.js";
import { createBotResourceCandidates, readBotResourceGitHubReviewConfig, resolveBotResourceGitHubReviewAccess } from "../bots/resource-grant-candidates.js";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../bots/integration-client.js";
import { EmployeeMailboxes } from "../rabbits/mailboxes.js";
import { createBotIntegrationTools } from "../bots/integration-tools.js";
import { createBotInteractionService, type BotInteractionService } from "../bots/interactions.js";
import { createBotMemoryService, type BotMemoryService } from "../bots/memory-service.js";
import { createBotModelRouteResolver } from "../bots/codex-route.js";
import { BotRuntimeRegistry } from "../bots/runtime-registry.js";
import { createBotTaskOrchestrator } from "../bots/task-orchestrator.js";
import { createBotToolDispatcher, sweepBotWorkspaceSaves } from "../bots/tool-dispatcher.js";
import { createBotProviderConnections, type BotProviderConnectionsService } from '../bots/provider-connections.js';
import { createClaudeTaskObserver } from '../bots/claude-task-observation.js';
import { createNativeBotTasks } from '../bots/native-task-service.js';
import { createBotExecutorReadiness } from '../bots/executor-readiness.js';
import type { NativeProviderProfileGuard } from '../ai-providers/native-provider-profile-guard.js';
import type { createCompanyBotRuntime } from "./company-bot-runtime.js";
import type { OwnedInferenceAnalytics } from '../bots/inference-analytics.js';
import { createBotInferenceComposition } from './bot-inference-composition.js';
import { createSlackPilotReviewDecision } from "../slack/pilot-review-decision.js";
import { closeOwnedInferenceAnalytics, createBotConnectionReconciler, createBotServicesCloser, startBotInteractionSweeper } from './bot-services-close.js';

/** Passes before the first run is admitted; any rest is finished in the background. */
const MAX_CHECKPOINT_RECONCILE_PASSES = 50;
const CHECKPOINT_RECONCILE_INTERVAL_MS = 5_000;
const SAVE_SWEEP_INTERVAL_MS = 10 * 60_000;
const INTERACTION_SWEEP_MS = 60_000;
const CONNECTION_RECONCILE_MS = 30_000;

/** One bounded pass; each owner and each admission fails independently. */
export async function runConnectionReconciliationPass(
  connections: Pick<BotConnections, "ownersWithPending" | "reconcile" | "pendingContinuations" | "ackContinuation" | "deferContinuation" | "deferOwner">,
  admit: BotContinuationAdmitter,
): Promise<void> {
  for (const ownerId of await connections.ownersWithPending()) {
    try {
      await connections.reconcile(ownerId);
    } catch (error: unknown) {
      console.warn("[bots] connection reconciliation failed:", error instanceof Error ? error.name : "UnknownError");
      try {
        await connections.deferOwner(ownerId);
      } catch (deferError: unknown) {
        console.warn("[bots] connection owner retry unavailable:", deferError instanceof Error ? deferError.name : "UnknownError");
      }
    }
    try {
      for (const continuation of await connections.pendingContinuations(ownerId)) {
        try {
          await admit({ userId: ownerId, source: "configured-container" }, continuation);
          await connections.ackContinuation(ownerId, continuation.clientRequestId);
        } catch (error: unknown) {
          console.warn("[bots] connection continuation failed:", error instanceof Error ? error.name : "UnknownError");
          try {
            await connections.deferContinuation(ownerId, continuation.clientRequestId);
          } catch (deferError: unknown) {
            console.warn("[bots] connection continuation retry unavailable:", deferError instanceof Error ? deferError.name : "UnknownError");
          }
        }
      }
    } catch (error: unknown) {
      console.warn("[bots] connection continuation lookup failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

export interface BotServices extends RoutineOriginStartup {
  readonly hasBoundScopeWorker: boolean;
  mailboxes?: EmployeeMailboxes;
  routineCli?: RoutineCliRuntime;
  routineDestination?: ReturnType<typeof createRoutineCliDestinationService>;
  routines?: BotRoutineExecution;
  purgeGoogleAccount?(command: GooglePilotPurgeCommand, signal?: AbortSignal): Promise<GooglePilotPurgeReceipt>;
  providerConnections?: BotProviderConnectionsService;
  chatgptPlanPeers?: ChatGptPlanPeers;
  cancelOpenAiInference?(): void;
  cancelAnthropicInference?(): void;
  recipes: BotRecipeCatalog;
  instantiation: BotInstantiation;
  recovery: ManagedCustomRecovery;
  authority: BotAuthority;
  /**
   * Starts completing started connection requests. Called once the chat
   * orchestrator exists, with the admitter that continues each task.
   */
  startConnectionReconciler(admit: BotContinuationAdmitter): void;
  interactions: BotInteractionService;
  memory: BotMemoryService;
  grants: BotGrantService;
  resourceGrants: BotResourceGrantService;
  botChats: BotChatLookup;
  tasks(ownerId: string, chatId: string): Promise<import("@matrix-os/contracts").BotTaskSummary[]>;
  /** Present only when the scope runtime can run bot workloads. */
  adapter?: CanonicalChatProviderAdapter<BotChatState>;
  managedAdapter?: CanonicalChatProviderAdapter;
  /**
   * Where the rabbits module, which starts after bot services, connects its instruction sync to run admission.
   * Present only when bot workloads can run.
   */
  rabbitInstructions?: Pick<RabbitInstructionAdmission, "connect">;
  slackThreadContext?: PrivateSlackThreadContext;
  slackMentionSummaries?: SlackMentionSummaries;
  close(): Promise<void>;
}

export async function startBots(options: {
  mailboxMembership?: Pick<import("../collaboration/organization-precondition.js").OrganizationPrecondition, "require">;
  /** null explicitly disables Slack; undefined preserves legacy callers. */
  slackPlatform?: SlackBotPlatform | null;
  /** Native Gmail from chat harnesses: bound to this owner's Google broker runtime. */
  gmailChat?: import('../google-data/runtime/chat-gmail-runtime.js').GmailChatRuntime;
  routineCliTransport?: { binPath: string; endpoint: string };
  routineActionPlatform?: { platformUrl: string; token: string; handle: string; machineId: string; runtimeSlot: string };
  /** This owner host transfers runtime lifecycle ownership; it retains its database pool. */
  chatAnalytics?: OwnedInferenceAnalytics;
  toolOutputKey?: Buffer;
  runtimeOwnerId?: string | null;
  /** Fixed trusted runtime config only; preserve each actual principal's existing owner data. */
  configuredOwnerIds?: readonly string[];
  googlePilot?: GoogleDataPilotConfig;
  googleCopies?: GooglePilotStorage;
  executionAdmissionFence?: ExecutionAdmissionFence;
  pendingExecutionCount?: () => number;
  qualifiedFundedConfig?: FundedAiRuntimeConfig;
  computerId?: string | null;
  nativeProfileGuard?: NativeProviderProfileGuard;
  matrixOpenAi?: import("../bots/matrix-openai-api.js").MatrixOpenAiAuthority;
  matrixAnthropic?: import("../bots/matrix-anthropic-api.js").MatrixAnthropicAuthority;
  homePath: string;
  repository: Pick<ChatRepository, "kysely" | "withTransaction" | "withContextTransaction" | "publishCommittedExternalOutbox" | "get" | "getTurnRunContext" | "getDetailPage" | "findTurnAdmission" | "findQueuedAdmission" | "appendRoutineReceipt">;
  agents: ChatAgentStore;
  executionRoots: Pick<ChatExecutionRootResolver, "resolve">;
  providers: { getSnapshot(): Promise<AiProviderSnapshotV3> };
  host?: ScopeRuntimeHost;
  /** How the gateway reaches the owner's integrations; without it bots have no integration tools. */
  integrations?: BotIntegrationTransport;
  jev?: JevBotWorkflowDependencies;
  managedMcp?: { client: import("../chat/managed-pi-mcp-client.js").ManagedPiMcpClient; approvals: import("../chat/custom-mcp-approval-client.js").CustomMcpApprovalClient };
  sharedBrowser?: import("../shared-browser/broker.js").SharedBrowserBroker;
  fundedCredentialProvider?: MatrixFundedCredentialProvider;
  fundedAdmission?: FundedAdmissionQueue;
  now?: () => Date;
  group?: Pick<ReturnType<typeof createCompanyBotRuntime>, "authorizeGroup" | "resolveGroupRun" | "resolveGroupRoute" | "getGroupRevocation">;
  /** Test hook for startup checkpoint passes; bounded to the defaults. */
  checkpointReconcile?: { passes?: number; intervalMs?: number };
}): Promise<BotServices | undefined> {
  const pilot = options.googlePilot ?? { enabled: false as const };
  const now = () => options.now?.() ?? new Date();
  const lifetime = new AbortController();
  // Register each acquired resource immediately: any later startup failure must drain it.
  const startupCleanup: Array<() => void | Promise<void>> = [];
  const startupDrain: Array<() => void | Promise<void>> = [];
  try {
  startupCleanup.push(() => closeOwnedInferenceAnalytics(options.chatAnalytics));
  if (pilot.enabled && (pilot.ownerId !== options.runtimeOwnerId || !options.googleCopies || !options.host?.available || !options.executionAdmissionFence || !options.pendingExecutionCount || !options.integrations)) throw new Error('Google pilot unavailable');
  if (pilot.enabled && options.qualifiedFundedConfig && options.qualifiedFundedConfig.identity.ownerId !== pilot.ownerId) throw new Error('Google pilot unavailable');
  const db = ownerBotExecutor(options.repository.kysely);
  try {
    await bootstrapBotDatabase(db);
    // Routine privacy depends on durable inherited scopes even when sharing is disabled.
    await bootstrapCollaborationDatabase(db as never);
  } catch (error: unknown) {
    console.warn("[bots] bot state unavailable:", error instanceof Error ? error.name : "UnknownError");
    if (pilot.enabled) throw new Error("Google pilot unavailable");
    await closeOwnedInferenceAnalytics(options.chatAnalytics);
    return undefined;
  }
  const recipes = createBotRecipeCatalog();
  const isolatedConfig = parseIsolatedChatEnvelope(process.env.MATRIX_ISOLATED_CHAT_ENVELOPE);
  const isolatedChat = isolatedConfig ? createIsolatedChatAuthority({ config: isolatedConfig, db,
    identity: () => ({ ownerId: options.runtimeOwnerId ?? "", machineId: process.env.MATRIX_MACHINE_ID ?? "",
      runtimeSlot: process.env.MATRIX_RUNTIME_SLOT ?? "", runtimeTokenEpoch: Number(process.env.MATRIX_RUNTIME_TOKEN_EPOCH),
      credentialSha256: createHash("sha256").update(process.env.MATRIX_FUNDED_AI_RUNTIME_TOKEN ?? "").digest("hex"),
      sourceSha: readReleaseInfo()?.gitCommit ?? process.env.MATRIX_BUILD_SHA ?? "" }), now,
    verifyCanonical: async binding => {
      const agent = await options.agents.get({ type: "personal", ownerId: binding.ownerId }, binding.botId);
      return Boolean(agent && !agent.archived && agent.recipeRef && agent.recipeRef.recipeId === binding.recipeRef?.recipeId
        && agent.recipeRef.version === binding.recipeRef.version && recipes.resolve(agent.recipeRef).identitySource === "owner_soul");
    } }) : undefined;
  const customRecipes = createChatAgentRecipeResolver({ homePath: options.homePath,
    skillsRoot: await discoverChatAgentRecipeSkillsRoot({}), services: listServices().map(({ id, name }) => ({ id, name })) });
  const procedures = createBotProcedureResolver({ db, agents: options.agents, recipes, customRecipes });
  const resolveProcedure = (ownerId: string, agent: import("@matrix-os/contracts").ChatAgent) => procedures.resolve(ownerId, agent);

  const chatgptPlanPeers = options.runtimeOwnerId && options.computerId
    ? createChatGptPlanPeers({ db, ownerId: options.runtimeOwnerId, computerId: options.computerId,
      authorizeRoutine: async (binding, signal) => {
        signal.throwIfAborted();
        if (isManagedPiBinding(binding)) throw new BotBrokerActionError("not_granted");
        const occurrence = await routines.assertOccurrencePhase(binding);
        signal.throwIfAborted();
        return occurrence;
      } }) : undefined;
  startupCleanup.push(() => { chatgptPlanPeers?.close(); });
  // Prepared tool work must recheck both definition and current native source consent.
  const revalidateNativeSource = createBotSourceRevalidator({ lifetime: lifetime.signal, revalidateDefinition: (binding,executor) => procedures.revalidate(binding,executor),
    ...(chatgptPlanPeers ? { chatgptPlan: chatgptPlanPeers } : {}), ...(options.matrixOpenAi ? { matrixOpenAi: options.matrixOpenAi } : {}), ...(options.matrixAnthropic ? { matrixAnthropic: options.matrixAnthropic } : {}) });
  const revalidateSource:typeof revalidateNativeSource=async(binding,signal,executor)=>{if(!isManagedPiBinding(binding) && binding.requestClass==="background") await routines.assertBinding(binding,executor);await revalidateNativeSource(binding,signal,executor);};
  const isActiveManagedAgent = async (ownerId: string, botId: string) => {
    const agent = await options.agents.get({ type: "personal", ownerId }, botId);
    return Boolean(agent?.recipeRef && !agent.archived);
  };
  const providerConnections = createBotProviderConnections({ ...(chatgptPlanPeers ? { chatgptPlan: chatgptPlanPeers } : {}), db, ownerId: options.runtimeOwnerId ?? '', computerId: options.computerId ?? '',
    agentExists: isActiveManagedAgent,
    observeClaude: options.nativeProfileGuard && options.host?.available ? createClaudeTaskObserver({ homePath: options.homePath, providers: options.providers })
      : async () => ({ available: false, reason: 'unsupported_runtime' }),
  });
  const routineDestination = createRoutineCliDestinationService({ db, agents: options.agents, ownerId: options.runtimeOwnerId, computerId: options.computerId, configuredOwnerIds: options.configuredOwnerIds });
  const bindings = createBotBindingsRepository(db);
  const instantiation = createBotInstantiation({
    db,
    chats: options.repository,
    agents: options.agents,
    recipes,
    personality: { homePath: options.homePath, runtimeOwnerId: options.runtimeOwnerId },
    validateSelection: createBotCreationSelectionValidator({ available: () => Boolean(options.host?.available), providers: options.providers,
      ...(options.matrixOpenAi ? { matrixOpenAi: options.matrixOpenAi } : {}), ...(options.matrixAnthropic ? { matrixAnthropic: options.matrixAnthropic } : {}), ...(chatgptPlanPeers ? { chatgptPlan: chatgptPlanPeers } : {}) }),
    customRecipes,
    ensureWorkspace: (botId) => ensureBotWorkspace(options.homePath, botId),
  });
  let recoveryRegistry: BotRuntimeRegistry | undefined;
  const recovery = createManagedCustomRecovery({ chats: options.repository, agents: options.agents, customRecipes,
    validateSelection: createBotCreationSelectionValidator({ available: () => Boolean(options.host?.available), providers: options.providers }),
    ensureWorkspace: botId => ensureBotWorkspace(options.homePath, botId),
    hasLiveRuntime: (ownerId, chatId) => recoveryRegistry?.hasChatRuntime(ownerId, chatId) ?? false });
  const reconciler = createBotOperationReconciler({ operations: createBotOperationsRepository(db), instantiation });
  startupCleanup.push(() => reconciler.stop());
  await reconciler.start();
  const transact = createBotStateTransactions(options.repository);
  const routineApprovals=createBotRoutineApprovals({db,transact,source:chatgptPlanPeers,now:options.now,definitionRevision:async(ownerId,botId)=>{const agent=await options.agents.get({type:"personal",ownerId},botId);if(!agent?.recipeRef || agent.archived) throw new BotStateError("not_found");return agent.revision;}});
  // Rabbit rules and pause (FR-16, FR-35), shared by the broker gate and the routine scheduler. TODO(D25): read
  // studio_v2_rabbits through WS-2's public-api.featureGate port once bots can reach it (bots start before the
  // Studio v2 composer).
  const rabbitGate = {
    enabled: () => envRabbitFeatureGate(process.env).isEnabled("studio_v2_rabbits"),
    paused: createRabbitPauseReader(db),
  };
  // FR-16 rabbit rules and FR-35 pause for tool calls, built at registration (see rabbitGate for the flag source,
  // TODO(D25)). The broker and the dispatch wrapper below check before a tool starts; each concrete tool with slow
  // work of its own (integration call, GitHub action, file write) also gets `assertEffect` as its last check.
  const rabbitActionGate = createRabbitActionGate(createRabbitActionPolicy(db), rabbitGate);
  // The scheduler reads the pause twice over: `paused` before it claims or authorizes, and `pauseHold` inside the
  // repository's own scans and dispatch transaction, where the pause and the occurrence are decided together.
  const routines=createBotRoutineExecution({db,transact,approvals:routineApprovals,available:()=>Boolean(options.host?.available),
    paused:createRabbitPauseCheck(rabbitGate),pauseHold:createRabbitPauseHold(rabbitGate),now:options.now});
  // A run never starts on instructions a saved character edit has not reached yet. Built here from the profile
  // repository alone; the rabbits module connects its sync through `BotServices.rabbitInstructions` when it starts.
  const rabbitInstructions = createRabbitInstructionAdmission({ enabled: rabbitGate.enabled,
    repository: new RabbitProfileRepository(db as unknown as import("kysely").Kysely<unknown>) });
  const enrolledPlatform: SlackBotPlatform | null | undefined = options.slackPlatform === undefined
    ? options.routineActionPlatform : options.slackPlatform;
  const devTarget = enrolledPlatform?.devTarget;
  const enrolledSlackEnabled = enrolledPlatform && (devTarget
    ? enrolledPlatform.runtimeSlot === "dev" && enrolledPlatform.handle === devTarget.handle
      && enrolledPlatform.machineId === devTarget.machineId && options.runtimeOwnerId === devTarget.ownerId
      && options.computerId === devTarget.handle
    : /^pr-[1-9][0-9]{0,8}$/.test(enrolledPlatform.runtimeSlot) && enrolledPlatform.handle === enrolledPlatform.runtimeSlot);
  const corePlatform = options.routineActionPlatform;
  const corePreview = corePlatform && options.runtimeOwnerId && /^pr-[1-9][0-9]{0,8}$/.test(corePlatform.runtimeSlot) && corePlatform.handle === corePlatform.runtimeSlot;
  const integrationClient = options.integrations || corePreview || (enrolledSlackEnabled && options.runtimeOwnerId)
    ? createBotIntegrationClient(options.integrations ?? (async () => new Response(null, {status:503}))) : undefined;
  let enrolledSlack: EnrolledSlackReadSource | undefined;
  const mailboxes = integrationClient && new EmployeeMailboxes(options.repository.kysely as unknown as import("kysely").Kysely<unknown>, integrationClient, rabbitGate.enabled, options.mailboxMembership);
  const integrationTools = integrationClient
    ? createBotIntegrationTools({ mailboxes, client: integrationClient, enrolledSlack: { owns:id=>id.startsWith("slack_enrolled_"), inventory:(binding,signal)=>enrolledSlack?.inventory(binding,signal)??Promise.resolve(undefined), call:(binding,args,signal)=>{ if(!enrolledSlack)throw new BotStateError("not_found");return enrolledSlack.call(binding,args,signal); } }, homePath: options.homePath, transact, recipes, resolveProcedure, agents: options.agents, assertSource: revalidateSource,
      assertEffect: (binding, args) => rabbitActionGate.assertEffect(binding, { capability: "integration.call", args }),
      assertSharedAttachmentSource: createSharedAttachmentSource({ roots: options.executionRoots, group: options.group }) })
    : undefined;
  const connections = integrationClient && integrationTools
    ? createBotConnections({ client: integrationClient, transact, tools: integrationTools })
    : undefined;
  const accessHandlers=createBotAccessHandlers({tools:integrationTools??{declaredEffects:async()=>[]}});
  const interactions = createBotInteractionService({transact,handlers:{...accessHandlers,
    decideApproval:(tx,interaction,decision)=>(interaction.payload as {tool?:string}).tool==="routine.activate" ? routineApprovals.decide(tx,interaction,decision) : accessHandlers.decideApproval(tx,interaction,decision),
    ...(connections ? {startConnect:connections.startConnect} : {}),
  }});
  const routineOriginRuntime = createRoutineOriginStartup({ db, transact, repository: options.repository, interactions, agents: options.agents,
    computerId: options.computerId ?? undefined, platform: options.routineActionPlatform, now: options.now });
  const authority = createBotAuthority({ resolveProcedure, transact, agents: options.agents, recipes, ...(integrationClient ? { client: integrationClient } : {}) });
  const connectionReconciler = createBotConnectionReconciler({ available: Boolean(connections), intervalMs: CONNECTION_RECONCILE_MS,
    reconcile: admit => runConnectionReconciliationPass(connections!, admit) });
  const startConnectionReconciler = connectionReconciler.start;
  const stopConnections = connectionReconciler.stop;
  startupCleanup.push(stopConnections);
  const memory = createBotMemoryService({ transact });
  const grants = createBotGrantService({ transact });
  const githubDeveloperStatus = (signal: AbortSignal) => getGithubDeveloperStatus({ homePath: options.homePath,
    runCommand: (command, args, commandOptions) => promisify(execFile)(command, args, { ...commandOptions,
      encoding: "utf8", killSignal: "SIGKILL", signal: AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(commandOptions.timeout)]) }) });
  const createScopedGithubReviewClient = ({ ownerId, repository }: Pick<Parameters<typeof createGithubDeveloperReviewClient>[0], "ownerId" | "repository">) =>
    createGithubDeveloperReviewClient({ homePath: options.homePath, ownerId, repository,
      async status(signal) {
        const status = await githubDeveloperStatus(signal);
        return { user: status.user, ready: status.authenticated && status.gitProtocol === "ssh" && status.sshStatus === "verified" };
      },
    });
  const githubReview = readBotResourceGitHubReviewConfig(process.env);
  const githubReviewClient = enrolledSlackEnabled && devTarget?.agentRoutes && options.runtimeOwnerId && githubReview
    ? createScopedGithubReviewClient({ ownerId: options.runtimeOwnerId, repository: githubReview }) : undefined;
  const githubReviewAccess = resolveBotResourceGitHubReviewAccess({
    env: process.env,
    identity: { ownerId: options.runtimeOwnerId, computerId: options.computerId, runtime: options.routineActionPlatform },
    legacyClient: githubReviewClient,
    createPreviewClient: createScopedGithubReviewClient,
  });
  let pilotReviewRules: SlackPilotReviewRules | undefined;
  if (options.host?.available && githubReviewClient && githubReview && enrolledPlatform && devTarget && options.runtimeOwnerId === devTarget.ownerId
    && enrolledPlatform.runtimeSlot === "dev" && options.computerId === devTarget.handle && enrolledPlatform.machineId === devTarget.machineId) {
    try {
      pilotReviewRules = await createSlackPilotReviewRules({
        db, ownerId: devTarget.ownerId, runtimeId: devTarget.machineId, repository: githubReview,
        discoverEnrollment: createDevPilotEnrollmentReader(enrolledPlatform), isActiveManagedAgent, now,
        async readReviewPolicy(agentId) {
          return (await options.agents.get({ type: "personal", ownerId: devTarget.ownerId }, agentId))?.slackReviewPolicy;
        },
      });
    } catch (error: unknown) {
      console.warn("[slack-pilot-review] rule storage unavailable:", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const slackAgentRoutes = createSlackAgentRouteLane({
    platform: enrolledPlatform, ownerId: options.runtimeOwnerId, computerId: options.computerId,
    transact, isActiveManagedAgent, repository: githubReview,
    github: githubReviewClient,
    pilotReviewRules,
  });
  const appResourceGrants = createBotResourceGrantService({ transact, now, isActiveManagedAgent, providers: createBotResourceCandidates({
    ...githubReviewAccess, runtimeOwnerId: options.runtimeOwnerId, slackRouteChannels: slackAgentRoutes?.listChannels,
    readPilotChannel: enrolledPlatform && devTarget && enrolledSlackEnabled ? createPilotChannelReader(enrolledPlatform) : undefined,
  }) });
  const resourceGrants = pilotReviewRules
    ? withSlackPilotReviewGrants(appResourceGrants, pilotReviewRules,
      (ownerId, chatId) => retireRevokedSlackJobs(db, ownerId, chatId, runId => orchestrator.cancel(runId)))
    : appResourceGrants;
  const stopSweep = startBotInteractionSweeper({ intervalMs: INTERACTION_SWEEP_MS, expire: () => interactions.expireAllDue() });
  startupCleanup.push(stopSweep);
  const botChats = createCustomBotChats({ chats: options.repository, agents: options.agents });
  const tasks: BotServices["tasks"] = async (ownerId, chatId) => {
    const botId = await botChats.directBot({ type: "personal", ownerId }, chatId);
    if (!botId) return [];
    return transact(ownerId, async (tx) => (await createBotTasksRepository(tx.db).listOpen({ ownerId, botId, chatId }, tx.db))
      .map((task) => ({ taskId: task.taskId, chatId: task.chatId, agentId: task.botId,
        ...(task.runId ? { runId: task.runId } : {}),
        status: task.status, ...(task.blockedReason ? { blockedReason: task.blockedReason } : {}),
        revision: task.revision, updatedAt: task.updatedAt })));
  };
  const host = options.host;
  if (!host?.available) {
    startupCleanup.push(async () => { await routineOriginRuntime.routineOrigin?.close(); });
  routineOriginRuntime.routineOrigin?.start();
    return {
      ...routineOriginRuntime,
      // No scope host, so no scope workers (664604b35a made this required on BotServices).
      hasBoundScopeWorker: false,
      mailboxes, recipes, instantiation, recovery, interactions, memory, grants, resourceGrants, authority, botChats, tasks, routineDestination, startConnectionReconciler, providerConnections, chatgptPlanPeers, routines,
      async close() {
        await routineOriginRuntime.routineOrigin?.close();
        await routines.stop();
        chatgptPlanPeers?.close();
        await stopConnections();
        await stopSweep();
        await reconciler.stop();
        await closeOwnedInferenceAnalytics(options.chatAnalytics);
      },
    };
  }

  const checkpoints = createBotCheckpointsRepository(db);
  const managedCheckpoints = createManagedPiCheckpointsRepository(db);
  const startedAt = now().toISOString();
  // Both namespaces can exceed one bounded batch after a crash. Keep draining
  // only pre-start rows, without replaying any tool effect.
  const reconcileCheckpoints = async (at: string) => {
    const botChanged = await checkpoints.reconcileDispatched({ olderThan: startedAt, now: at });
    const managedChanged = await managedCheckpoints.reconcileDispatched({ olderThan: startedAt, now: at });
    return botChanged + managedChanged;
  };
  const passes = Math.max(1, Math.min(Math.trunc(options.checkpointReconcile?.passes ?? MAX_CHECKPOINT_RECONCILE_PASSES), MAX_CHECKPOINT_RECONCILE_PASSES));
  const interval = Math.max(10, Math.min(Math.trunc(options.checkpointReconcile?.intervalMs ?? CHECKPOINT_RECONCILE_INTERVAL_MS), CHECKPOINT_RECONCILE_INTERVAL_MS));
  let leftover = true;
  for (let pass = 0; pass < passes && leftover; pass += 1) {
    leftover = await reconcileCheckpoints(startedAt) > 0;
  }
  // Checkpoints from before this start are all closed eventually: one bounded pass per tick until none remain.
  let reconciling: Promise<unknown> | undefined;
  const checkpointTimer = leftover ? setInterval(() => {
    reconciling ??= reconcileCheckpoints(now().toISOString())
      .then((changed) => { if (changed === 0 && checkpointTimer) clearInterval(checkpointTimer); })
      .catch((error: unknown) => {
        console.warn("[bots] checkpoint reconciliation failed:", error instanceof Error ? error.name : "UnknownError");
      })
      .finally(() => { reconciling = undefined; });
  }, interval) : undefined;
  checkpointTimer?.unref();
  startupCleanup.push(async () => { if (checkpointTimer) clearInterval(checkpointTimer); await reconciling; });
  // Staged saves a stopped process left behind are removed at start and then periodically.
  let sweepingSaves: Promise<unknown> | undefined;
  const sweepSaves = () => {
    sweepingSaves ??= sweepBotWorkspaceSaves(options.homePath).catch((error: unknown) => {
      console.warn("[bots] staged save cleanup failed:", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { sweepingSaves = undefined; });
  };
  sweepSaves();
  const saveSweepTimer = setInterval(sweepSaves, SAVE_SWEEP_INTERVAL_MS);
  saveSweepTimer.unref();
  startupCleanup.push(async () => { clearInterval(saveSweepTimer); await sweepingSaves; });

  const registry = new BotRuntimeRegistry();
  const routineCli = options.routineActionPlatform && options.computerId && options.configuredOwnerIds?.length
    ? createRoutineCliRuntime({ db, computerId: options.computerId, configuredOwnerIds: options.configuredOwnerIds,
      agents: options.agents, repository: options.repository, transact, approvals: routineApprovals, control: routines, registry,
      directChatContexts: createRoutineDirectChatContexts({ db, agents: options.agents, repository: options.repository,
        ensureWorkspace: botId => ensureBotWorkspace(options.homePath, botId), now: options.now }),
      platform: options.routineActionPlatform, now: options.now }) : undefined;
  recoveryRegistry = registry;
  startupCleanup.push(() => { registry.shutdown(); });
  startupCleanup.push(async () => { await routineCli?.close(); });
  const qualifiedCredentials = pilot.enabled && options.qualifiedFundedConfig
    ? createGoogleQualifiedCredentialManager(options.qualifiedFundedConfig) : undefined;
  startupCleanup.push(async () => { await qualifiedCredentials?.close(); });
  const googleData = await createGoogleBrokerRuntime({ database: options.repository.kysely, registry, pilotAdmission: pilot,
    ...(qualifiedCredentials ? { qualifiedCredentials } : {}),
    ...(options.googleCopies ? { admitContext: createGoogleContextAdmission({ registry, repository: options.repository, adapter: options.googleCopies.context }) } : {}),
    ...(options.matrixOpenAi ? { openaiCredentials: options.matrixOpenAi } : {}), ...(options.matrixAnthropic ? { credentials: options.matrixAnthropic } : {}),
    ...(options.integrations ? { transport: options.integrations } : {}),
    ...(options.gmailChat ? { chatRoutes: options.gmailChat.routes } : {}) });
  startupCleanup.push(() => googleData.close());
  const transcriptSessions = createHarnessTranscriptSessions(options.repository.kysely);
  if (pilot.enabled && options.googleCopies) await transcriptSessions.migrate();
  options.gmailChat?.bind({ prepareCollection: googleData.prepareChatCollection, disclosures: googleData.disclosures,
    processingEnabled: ownerId => pilot.enabled && pilot.ownerId === ownerId,
    // Only the pilot copy lifecycle purges harness transcripts; elsewhere external harness routes stay ineligible.
    transcriptCoverage: new Set<string>(pilot.enabled && options.googleCopies ? [CLAUDE_GMAIL_HARNESS_ID] : []),
    async recordTranscript(input) {
      if (!pilot.enabled || !options.googleCopies || input.harnessId !== CLAUDE_GMAIL_HARNESS_ID) throw new Error('Transcript retention unavailable');
      await options.googleCopies.provenance.record(claudeTranscriptCopy(input));
    },
    async recordSession(input) {
      if (!pilot.enabled || !options.googleCopies) throw new Error('Transcript retention unavailable');
      await transcriptSessions.record(input);
    } });
  startupCleanup.push(() => options.gmailChat?.close());
  const copyLifecycle = pilot.enabled ? await createGooglePilotCopyLifecycle({ database: options.repository.kysely,
    ownerId: pilot.ownerId, storage: options.googleCopies!, repository: options.repository, registry, homePath: options.homePath,
    fence: options.executionAdmissionFence!, pendingCount: options.pendingExecutionCount! }) : undefined;
  startupDrain.push(async () => { await copyLifecycle?.close(); });
  const purgeDelivery = copyLifecycle ? createGooglePurgeDeliveryPoller({ ownerId: options.runtimeOwnerId!,
    transport: options.integrations!, purgeAccount: copyLifecycle.purgeAccount, lifetime: lifetime.signal }) : undefined;
  startupDrain.push(async () => { await purgeDelivery?.close(); });
  let brokerTool: import('../bots/broker-actions.js').BotBrokerActions['callTool'] = async () => { throw new Error('Bot broker not registered'); };
  const jevTools = options.jev ? createBotJevTools({ agents: options.agents, recipes, workflow: options.jev,
    signalFor: binding => registry.inferenceSignal(binding) ?? undefined,
    listGrants: (ownerId, botId) => createBotGrantsRepository(db).listLive({ ownerId, botId, audience: "direct", now: now().toISOString() }),
    ...(integrationTools ? { ensureAccess: (binding: import("../bots/runtime-registry.js").BotRuntimeBinding, signal: AbortSignal) => integrationTools.ensureAccess(binding, "gmail", ["read", "label"], signal) } : {}),
  }) : undefined;
  startupCleanup.push(async () => { await jevTools?.close(); });
  const admission = createPrivateBotAdmission({ db, host, roots: options.executionRoots, registry, homePath: options.homePath,
    ...(options.group ? { authorizeGroup: options.group.authorizeGroup, getGroupRevocation: options.group.getGroupRevocation } : {}) });
  const managedRoutineCli = routineCli && options.routineCliTransport ? { runtime: routineCli, ...options.routineCliTransport } : undefined;
  const managedCapabilities: import("@matrix-os/contracts").BotToolCapability[] = [
    "github.developer",
    ...(managedRoutineCli ? ["routine.cli"] as const : []),
    ...(options.sharedBrowser ? ["browser.action"] as const : []),
    ...(integrationClient ? ["integration.inventory", "integration.describe", "integration.call"] as const : []),
    ...(options.managedMcp ? ["mcp.inventory", "mcp.describe", "mcp.search", "mcp.call"] as const : []),
  ];
  const managedAdmission = createManagedPiAdmission({ ...(options.matrixOpenAi ? { matrixOpenAi: options.matrixOpenAi } : {}), ...(options.matrixAnthropic ? { matrixAnthropic: options.matrixAnthropic } : {}), ...(chatgptPlanPeers ? { chatgptPlan: chatgptPlanPeers } : {}), db, homePath: options.homePath, host, registry, roots: options.executionRoots,
    supervisedBrowser: identity => typeof options.sharedBrowser?.authorizeAction === "function" && options.sharedBrowser.allowsSupervisedRun(identity),
    toolCapabilities: managedCapabilities });
  const ownerTools = createManagedPiOwnerTools({ authorizeExternalEgress: googleData.assertToolEgressAllowed, googleCollection: { prepare: googleData.prepareCollection }, githubDeveloper: true, toolOutputKey: options.toolOutputKey, authority: managedAdmission.toolAuthority, signalFor: binding => registry.inferenceSignal(binding),
    ...(options.sharedBrowser ? { sharedBrowser: options.sharedBrowser } : {}),
    ...(integrationClient ? { integrations: integrationClient } : {}),
    ...(options.managedMcp ? { mcp: options.managedMcp.client, approvals: options.managedMcp.approvals } : {}) });
  const githubDeveloperService = createGithubDeveloperService({ homePath: options.homePath, status: githubDeveloperStatus });
  const githubDeveloper = createBotGithubDeveloperTools({ transact, now: options.now, service: githubDeveloperService,
    authorizeManaged: (binding, request, plan, signal) => ownerTools.authorizeGithub(binding, request, plan, signal),
    assertEffect: (binding, request) => rabbitActionGate.assertEffect(binding, request),
  });
  let forgetRun: (runId: string) => void = () => undefined;
  const inputHistory = createBotInputHistoryReader(options.repository);
  let slackThreadContext: PrivateSlackThreadContext | undefined;
  let slackMentionSummaries: SlackMentionSummaries | undefined;
  let slackRules: SlackRuleTools | undefined;
  const platform = enrolledPlatform;
  if (platform && options.runtimeOwnerId && enrolledSlackEnabled) {
    try {
      const slackClient = createSlackOwnerClient(platform);
      const botAvailable = async (target: {ownerId:string;botId:string;chatId:string}) => {
        if (devTarget && (target.ownerId !== devTarget.ownerId || target.botId !== devTarget.botId || target.chatId !== devTarget.chatId)) return false;
        const bot = await options.agents.get({ type: "personal", ownerId: target.ownerId }, target.botId);
        return Boolean(bot?.recipeRef && !bot.archived);
      };
      const funded = options.qualifiedFundedConfig;
      const decidePilotReview = devTarget && slackAgentRoutes && options.fundedCredentialProvider
        && funded?.identity.ownerId === options.runtimeOwnerId && funded.identity.machineId === platform.machineId
        && funded.identity.runtimeSlot === platform.runtimeSlot
        ? createSlackPilotReviewDecision({ homePath: options.homePath, relayBaseUrl: funded.relayBaseUrl,
          fundedCredentialProvider: options.fundedCredentialProvider, fundedAdmission: options.fundedAdmission })
        : undefined;
      const routed = devTarget
        ? slackAgentRoutes && { ...slackAgentRoutes.worker, decidePilotReview,
          publishChatNotice: (event: import("../chat/records.js").ChatOutboxEvent) =>
            options.repository.publishCommittedExternalOutbox({ type: "personal", ownerId: devTarget.ownerId }, event),
        }
        : createSlackWorkspaceRouteResolver({
        ownerId: options.runtimeOwnerId, runtimeId: platform.machineId, transact,
        verifyChannel: slackClient.verifyWorkspaceChannel,
        async isActiveManagedAgent(ownerId, agentId) {
          const agent = await options.agents.get({ type: "personal", ownerId }, agentId);
          return Boolean(agent?.recipeRef && !agent.archived);
        },
      });
      slackMentionSummaries = await createSlackMentionSummaries({ db, ownerId: options.runtimeOwnerId, runtimeId: platform.machineId,
        authorize: slackClient.readThreadContextAccess, readThread: slackClient.readSummaryThread, botAvailable, routed });
      slackThreadContext = await createPrivateSlackThreadContext({
        db, ownerId: options.runtimeOwnerId, runtimeId: platform.machineId, authorize: slackClient.readThreadContextAccess,
        discoverEnrollment: slackClient.discoverThreadEnrollment,
        onReceive: slackMentionSummaries.receive,
        botAvailable,
      });
      slackRules = createSlackRuleTools({
        db, ownerId: options.runtimeOwnerId, runtimeId: platform.machineId, context: slackThreadContext,
        listScopedChannels: slackAgentRoutes?.listChannels,
        workspaceSource: devTarget ? undefined : slackClient.discoverWorkspaceSource,
        registerWorkspaceSource: devTarget ? undefined : slackClient.registerWorkspaceSource,
        afterCommit: chatId => retireRevokedSlackJobs(db, options.runtimeOwnerId!, chatId, runId => orchestrator.cancel(runId)),
      });
      enrolledSlack = createEnrolledSlackReadSource({ context: slackThreadContext, read: slackClient.readEnrolledContext });
    } catch (error) {
      console.warn("[bots] Slack thread context unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const orchestrator = createBotTaskOrchestrator({
    routineProposals: routineCli?.proposals,
    ...(chatgptPlanPeers ? { resolveRoutineProposalRoute: (ownerId: string, model: string) => chatgptPlanPeers.resolveRoutineProposal(ownerId, model) } : {}),
    selectedChatReader: createBotSelectedChatReader(options.repository),
    inputHistory,
    slackThreadContext: slackThreadContext?.prompt,
    slackSummaries: slackMentionSummaries,
    settingsProposals: (ownerId, chatId, runId, agentId) => canProposeBotSettings(options.repository.kysely, { type: "personal", ownerId }, chatId, runId, agentId),
    slackRuleTools:Boolean(slackRules),
    homePath: options.homePath, expectedOwnerId: options.runtimeOwnerId, assertSource: revalidateSource,
    ...(isolatedChat ? { isolatedChat } : {}),
    personality: { homePath: options.homePath, runtimeOwnerId: options.runtimeOwnerId },
    ...(options.group ?? {}),
    bindings,
    transact,
    interactions,
    routineTools:true,
    routineExecution:routines,
    beforeRun: rabbitInstructions.beforeRun,
    mailboxes,
    memory,
    agents: options.agents,
    recipes,
    resolveProcedure,
    resolveRoute: createBotModelRouteResolver({
      ...(options.matrixOpenAi ? { matrixOpenAi: options.matrixOpenAi } : {}), ...(options.matrixAnthropic ? { matrixAnthropic: options.matrixAnthropic } : {}),
      providers: options.providers,
      ...(chatgptPlanPeers ? { chatgptPlan: chatgptPlanPeers } : {}),
      ownerId: options.runtimeOwnerId ?? undefined,
      lifetime: lifetime.signal,
      ...(process.env.MATRIX_BOT_CODEX_MODEL !== undefined ? { codexModel: process.env.MATRIX_BOT_CODEX_MODEL } : {}),
    }),
    executorReady: createBotExecutorReadiness({
      runtimeOwnerId: options.runtimeOwnerId,
      computerId: options.computerId,
      connections: providerConnections,
      nativeTasks: Boolean(options.nativeProfileGuard),
    }),
    admission,
    registry,
    client: host.client,
    onRunFinished: (runId) => {
      jevTools?.finishRun(runId);
      forgetRun(runId);
    },
  });
  const nativeTasks = options.nativeProfileGuard ? createNativeBotTasks({ homePath: options.homePath, connections: providerConnections,
    registry, ...(routineCli && options.routineCliTransport ? { routineCli: { runtime: routineCli, ...options.routineCliTransport }, publishRoutineAction: orchestrator.publishRoutineAction } : {}), profileGuard: options.nativeProfileGuard, lifetime: lifetime.signal, callTool: (binding, request, signal) => brokerTool(binding, request, signal) }) : undefined;
  startupCleanup.push(async () => { await nativeTasks?.close(); });
  const managed = createManagedPiRuntime({ ...(copyLifecycle ? { quiescence: { onStopped: copyLifecycle.onStopped } } : {}), routineCli: managedRoutineCli, routineSignal: binding => registry.inferenceSignal(binding), toolOutputKey: options.toolOutputKey, personality: { homePath: options.homePath, runtimeOwnerId: options.runtimeOwnerId }, inputHistory, homePath: options.homePath, expectedOwnerId: options.runtimeOwnerId, assertSource: revalidateSource, ...(isolatedChat ? { isolatedChat } : {}), ...(options.matrixOpenAi ? { matrixOpenAi: options.matrixOpenAi } : {}), ...(options.matrixAnthropic ? { matrixAnthropic: options.matrixAnthropic } : {}), ...(chatgptPlanPeers ? { chatgptPlan: chatgptPlanPeers } : {}), ownerTools, admission: managedAdmission, host, providers: options.providers, lifetime: lifetime.signal,
    forgetRun: (runId) => forgetRun(runId), cancelInference: (binding) => registry.cancelInference(binding) });
  startupCleanup.push(() => managed.close());
  copyLifecycle?.bindManaged(managed);
  const tools = createBotToolDispatcher({
    authorizeExternalEgress: googleData.assertToolEgressAllowed,
    ...(pilot.enabled ? { artifactWrites: createGooglePilotArtifactAdmission(registry) } : {}),
    proposeSettings: orchestrator.proposeSettings,
    homePath: options.homePath, slackRules, githubDeveloper, managedRoutine: { execute: managed.executeRoutine }, routines, ...(jevTools ? { jev: jevTools } : {}), managedTools: ownerTools, managedWorkspace: managedAdmission.workspace, interactions, memory,
    assertSource: revalidateSource,
    assertEffect: (binding, request) => rabbitActionGate.assertEffect(binding, request),
    submittedArtifact: (binding, args) => isManagedPiBinding(binding) ? managed.readSubmittedArtifact(binding, args) : orchestrator.readSubmittedArtifact(binding, args),
    ...(integrationTools ? { integrations: integrationTools } : {}), ...(nativeTasks ? { nativeTask: nativeTasks } : {}),
  });
  const qualifiedTools: BotToolDispatcher = {
    effectClass: request => tools.effectClass(request),
    async prepare(binding, request, signal) {
      if (isolatedChat?.targets(binding)) throw new BotBrokerActionError("denied");
      await revalidateSource(binding, signal);
      if(!isManagedPiBinding(binding) && binding.requestClass==="background") await routines.assertTool(binding,request);
      await tools.prepare?.(binding, request, signal);
    },
    async dispatch(binding, request, signal) {
      if (isolatedChat?.targets(binding)) throw new BotBrokerActionError("denied");
      await revalidateSource(binding, signal);
      if(!isManagedPiBinding(binding) && binding.requestClass==="background") await routines.assertTool(binding,request);
      // The rabbit's rule and pause after the awaits above. The concrete tool reads them once more through its
      // `assertEffect`, after its own slow work and right before the effect.
      await rabbitActionGate.assertEffect(binding, request);
      return tools.dispatch(binding, request, signal);
    },
  };
  const inference = createBotInferenceComposition({ options, lifetime: lifetime.signal, googleData: googleData.inference,
    isolatedChat, chatgptPlan: chatgptPlanPeers, procedures, managedAdmission, managed, revalidateSource });
  const actions = createBotBrokerActions({
    ...(options.group ? { authorizeGroup: options.group.authorizeGroup } : {}),
    db,
    registry,
    sessions: createBotSessionsRepository(db),
    managedSessions: createManagedPiSessionsRepository(db, pilot.enabled ? options.googleCopies?.sessions : undefined),
    managedCheckpoints,
    checkpoints,
    runs: {
      loadRunSpec: (binding, reviewBatch) => isManagedPiBinding(binding)
        ? managed.runs.loadRunSpec(binding) : orchestrator.runSource.loadRunSpec(binding, reviewBatch),
      saveReviewResult: async (binding, result) => !isManagedPiBinding(binding)
        && Boolean(await orchestrator.runSource.saveReviewResult?.(binding, result)),
      readImageChunk: (binding, request) => isManagedPiBinding(binding) ? managed.runs.readImageChunk(binding, request) : orchestrator.runSource.readImageChunk(binding, request),
    },
    events: { publish: (binding, event) => isManagedPiBinding(binding) ? managed.events.publish(binding, event) : orchestrator.eventSink.publish(binding, event) },
    tools: qualifiedTools,
    actionGate: rabbitActionGate,
    inference: {
      ...inference,
      revalidateBinding: async binding => {
        if (binding.readonlySummary && (isManagedPiBinding(binding) || !await slackMentionSummaries?.assertAuthorized(binding))) return false;
        return await inference.revalidateBinding?.(binding) === true;
      },
      consumeReadonlyInference: async (binding, digest) => !isManagedPiBinding(binding)
        && Boolean(await slackMentionSummaries?.consumeInference(binding, digest)),
      selectedInputGuard: binding => {
        if (isManagedPiBinding(binding) || !orchestrator.hasSelectedChats(binding.runId)) return undefined;
        return async () => {
          try { return await orchestrator.selectedChatReference(binding) !== undefined; }
          catch (error: unknown) { console.warn("[bots] Selected Chat unavailable", error instanceof Error ? error.name : "UnknownError"); return false; }
        };
      },
    },
  });
  brokerTool = actions.callTool;
  forgetRun = (runId) => { githubDeveloper.closeRun(runId); actions.forgetRun(runId); };
  const unregister = registerBotBroker(host, actions);
  startupCleanup.push(unregister);
  googleData.start();
  copyLifecycle?.start();
  purgeDelivery?.start();
  const adapter = createMatrixBotChatProviderAdapter({
    toolOutputKey: options.toolOutputKey,
    orchestrator, routines, summaries: slackMentionSummaries, proposals: routineCli?.proposals,
    stopRuntime: (runtimeHandle) => admission.release(runtimeHandle),
  });
  startupCleanup.push(async () => { await routineOriginRuntime.routineOrigin?.close(); });
  routineOriginRuntime.routineOrigin?.start();
  return {
    ...routineOriginRuntime, routineCli, routineDestination,
    get hasBoundScopeWorker() { return registry.size > 0; },
    ...(copyLifecycle ? { purgeGoogleAccount: copyLifecycle.purgeAccount } : {}),
    recipes,
    routines,
    rabbitInstructions,
    mailboxes,
    instantiation,
    recovery,
    interactions,
    memory,
    grants,
    resourceGrants,
    authority,
    providerConnections,
    chatgptPlanPeers,
    startConnectionReconciler,
    botChats: { ...botChats, assertManagedCustom: (owner, agent, chatId) => procedures.assert(owner.ownerId, agent, chatId) },
    tasks,
    adapter,
    managedAdapter: managed.adapter,
    slackThreadContext,
    slackMentionSummaries,
    cancelOpenAiInference: () => registry.cancelOpenAiInference(),
    cancelAnthropicInference: () => registry.cancelAnthropicInference(),
    close: createBotServicesCloser({ lifetime, purgeDelivery, copyLifecycle, chatgptPlanPeers, unregister, registry, jevTools,
      checkpointTimer, saveSweepTimer, reconciling: () => reconciling, sweepingSaves: () => sweepingSaves,
      stopConnections, stopSweep, reconciler, nativeTasks, managed, googleData, qualifiedCredentials, chatAnalytics: options.chatAnalytics, additionalServices: [{ close: () => slackMentionSummaries?.close() }, { close: () => routineOriginRuntime.routineOrigin?.close() }, { close: () => routines.stop() }, { close: () => routineCli?.close() }, githubDeveloperService] }),
  };
  } catch (error: unknown) {
    lifetime.abort();
    // Keep draining even if an individual resource's cleanup fails.
    for (const cleanup of [...startupDrain.reverse(), ...startupCleanup.reverse()]) {
      try { await cleanup(); }
      catch (cleanupError: unknown) { console.warn('[bots] Startup cleanup unavailable', { errorClass: cleanupError instanceof Error ? 'Error' : 'UnknownError' }); }
    }
    throw error;
  }
}
