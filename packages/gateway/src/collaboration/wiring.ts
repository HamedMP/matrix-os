import { randomUUID } from "node:crypto";
import type { ScopeRuntimeHost } from "../scope-runtime-host/index.js";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import { sql, type Kysely } from "kysely";
import type { GatewayCollaborationConfig } from "./config.js";
import type { Hono } from "hono";
import type { UpgradeWebSocket } from "hono/ws";
import type { ChatRepository } from "../chat/repository.js";
import type { CanonicalChatOrchestrator } from "../chat/orchestrator.js";
import type { ChatProviderCatalogService } from "../chat/provider-catalog.js";
import type { CodingAgentProviderRegistry } from "../coding-agents/provider-registry.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import { CollaborationActorProofVerifier } from "./actor-proof.js";
import { CollaborationAuthority, CollaborationAuthorizationError } from "./authority.js";
import { CollaborationCapabilityRepository } from "./capability-repository.js";
import { CollaborationCapabilityEvaluator } from "./capability-evaluator.js";
import { drainActiveSharedRunsForCutover, GatewayCollaborationCutover } from "./cutover.js";
import { createOwnerProjectDeletion, type OwnerProjectDeletion, type OwnerProjectDeletionDependencies } from "./owner-project-deletion.js";
import { createCollaborationCutoverRoutes } from "./cutover-route.js";
import { createProjectGitBroker, type ProjectGitDriver, type ProjectGitOwnerIdentity } from "./project-git-broker.js";
import { createProjectAccessReadiness } from "./project-access-readiness.js";
import { createGatewayReadinessProbes } from "./gateway-readiness-probes.js";
import { createOwnerSourceReadinessProbes } from "./account-eligibility.js";
import { CollaborationChatAdapter } from "./chat-adapter.js";
import { CollaborationChatScopeService } from "./chat-scope.js";
import { bootstrapCollaborationDatabase, type OwnerCollaborationDatabase } from "./database.js";
import { CollaborationDirectoryOutbox } from "./directory-outbox.js";
import {
  createCollaborativeAppPresentationResolver,
  type CollaborativeAppPresentation,
} from "./collaborative-app-presentation.js";
import { CollaborationDiscussionAdapter } from "./discussion-adapter.js";
import { registerCollaborationEventWebSocketRoute } from "./event-websocket-route.js";
import { CollaborationControlClient, isMembershipEvidenceEvictor } from "./control-client.js";
import { DirectReplayCache, DirectTicketVerifier } from "./direct-auth.js";
import { createDirectSessionRoutes } from "./direct-routes.js";
import { DirectSessionService } from "./direct-sessions.js";
import { subscribeSessionRevocations } from "./session-revocation.js";
import { OwnerRuntimeSessionService } from "./owner-runtime-sessions.js";
import { registerCollaborationDirectWebSocketRoutes } from "./direct-websocket.js";
import { confirmationKeyFromRuntimeIdentity, ensureRuntimeIdentity } from "./runtime-identity.js";
import { CollaborationEventRegistry } from "./events.js";
import { CollaborationParticipantResolver } from "./participant-resolver.js";
import {
  createOrganizationPrecondition,
  type OrganizationMembershipSource,
  type OrganizationPrecondition,
} from "./organization-precondition.js";
import { OrganizationMembershipClient } from "./organization-membership-client.js";
import { CollaborationRepository } from "./repository.js";
import { CollaborationResourceCatalog } from "./resource-catalog.js";
import { StandaloneResourceScopeService } from "./standalone-resource-scope.js";
import type { AppInstanceAdapter } from "./app-instance-adapter.js";
import type { CollaborationResourceDriver, CollaborationResourceServices } from "./resource-routes.js";
import { createCollaborationUploadStager } from "./upload-stages.js";
import { createCollaborationRoutes } from "./routes.js";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import { createSharedAiRuntime, type SharedChatSandboxManifestSource, type SharedMatrixBotExtension } from "./shared-ai-runtime.js";
import { sanitizeSlackSharedRetryParts } from "../slack/stored-request.js";
import type { ReadinessSubject } from "./readiness-evaluator.js";
import { sandboxRequiredForResourceKind } from "./sandbox-readiness.js";
import type { CanonicalProviderSnapshotReader } from "../ai-providers/provider-settings-coordinators.js";
import { OwnerAccountEligibility } from "./account-eligibility.js";
import {
  CollaborationExecutionPolicyRepository,
  organizationAiSubmissionFromMembershipClient,
  type OrganizationAiSubmissionSource,
} from "./execution-policy.js";
import { CollaborationRunBindingRepository } from "./run-account-binding.js";
import { SharedRunOwnerSource } from "./shared-run-owner-source.js";
import { CollaborationRunLossRepository, startControlLossWatchdog } from "./shared-run-loss.js";
import type { CollaborationChatExecutionAdapter } from "./chat-execution-adapter.js";
import { CollaborationTerminalAdapter } from "./terminal-adapter.js";
import { TerminalControlCoordinator } from "./terminal-control.js";
import { CollaborationRevocationEnforcer, ProjectAccessRevocationEnforcer } from "./revocation-enforcer.js";
import { CollaborationTerminalDispatcher } from "./terminal-dispatcher.js";
import { CollaborationTerminalEventRegistry } from "./terminal-events.js";
import { TeamTerminalInputModes } from "./team-terminal-input-mode.js";
import { TeamTerminalService } from "./team-terminal-service.js";
import { TeamComputerShareService } from "./team-computer-share.js";
import { PRESET_POLICY_VERSION } from "./repository-shared.js";
import { registerCollaborationTerminalWebSocketRoute } from "./terminal-websocket-route.js";
import { createProjectTransitionJournal } from "./project-transition.js";
import { createProjectFence } from "./project-fence.js";
import { createProjectInheritanceResolver } from "./project-inheritance.js";
import {
  createCollaborationProjectLifecycle,
  type ProjectDeletionDriver,
  type ProjectTransferStager,
} from "./project-lifecycle.js";
import {
  createProjectInventoryService,
  type ProjectInventoryResourceSource,
} from "./project-inventory.js";
import { publishMissingProjectChatRoutes } from "./project-chat-routes.js";
import {
  createProjectChatAssignmentCoordinator,
  type ProjectChatAssignmentCoordinator,
} from "./project-chat-assignment.js";
import { createProjectSharingService, type ProjectSharingService } from "./project-sharing.js";
import { createProjectTransitionCoordinator } from "./project-transition-coordinator.js";
import { bootstrapOrganizationDriveDatabase, type OrganizationDriveDatabase } from "../organization-drive/database.js";
import { OrganizationDriveService } from "../organization-drive/service.js";
import type { R2Client } from "../sync/r2-client.js";
import type { AppRegistry } from "../app-db-registry.js";
import type { ImmutableCollaborativeBuildStore } from "../app-runtime/build-cache.js";
import { CollaborativeAppBuildResolver } from "./collaborative-app-build-resolver.js";
import {
  CollaborativeAppBuildBehaviorProbe,
  CollaborativeAppCapabilityVerifier,
  CollaborativeAppReadinessEvaluator,
} from "./collaborative-app-readiness.js";
import type { CollaborativeAppReadinessRepository } from "./collaborative-app-readiness-repository.js";
import type { CollaborativeAppReadinessRouteDependencies } from "./collaborative-app-readiness-routes.js";
import { CollaborativeAppShareService } from "./collaborative-app-share-service.js";
import { ChatScopeStopDrain } from "./chat-scope-stop-drain.js";
import { createSharedChatStopRecovery } from "./shared-chat-stop-recovery.js";
import type { SharedRuntimeStopClient } from "./shared-runtime-binding.js";
import type { CollaborativeAppShareRepository } from "./collaborative-app-share-repository.js";
import {
  CollaborationProjectScopeService,
  type CollaborationProjectSource,
} from "./project-scope.js";

const ARTIFACT_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000;
const ARTIFACT_CLEANUP_BATCH_SIZE = 1_000;

export {
  describeGatewayCollaborationConfiguration,
  loadGatewayCollaborationConfig,
  type GatewayCollaborationConfig,
  type GatewayCollaborationConfigurationFailure,
  type GatewayCollaborationConfigurationHealth,
} from "./config.js";
export { registerFailClosedCollaborationRoutes } from "./fail-closed.js";
export { constructGatewayCollaborationOrFailClosed } from "./construct.js";
export {
  createOrganizationPrecondition,
  type OrganizationMembershipAssertion,
  type OrganizationMembershipSource,
  type OrganizationPrecondition,
} from "./organization-precondition.js";

type GatewayCollaborationOptions = Parameters<typeof createPreparedGatewayCollaboration>[0];

export async function createGatewayCollaboration(options: GatewayCollaborationOptions) {
  const create = await prepareGatewayCollaborationDatabase(options.db);
  return create(options);
}

/** Await schema readiness before handing the owner a constructor capability.
 * The factory closes over this exact database; callers cannot replace it with
 * an unprepared pool. The unprepared constructor remains module-private. */
export async function prepareGatewayCollaborationDatabase(db: Kysely<OwnerCollaborationDatabase>) {
  await bootstrapCollaborationDatabase(db);
  return (options: GatewayCollaborationOptions) => createPreparedGatewayCollaboration({ ...options, db });
}

async function createPreparedGatewayCollaboration(options: {
  db: Kysely<OwnerCollaborationDatabase>;
  chatRepository: ChatRepository;
  config: GatewayCollaborationConfig;
  resolveParticipant?(actorId: string): Promise<{ actorId: string; displayName: string }>;
  resolveInvitationIdentifier?(identifier: string, organizationId: string): Promise<{ actorId: string; displayName: string }>;
  outboxFetch?: typeof fetch;
  projectLifecycleDrivers?: {
    stageTransfer: ProjectTransferStager;
    deleteProject: ProjectDeletionDriver;
  };
  startTimers?: boolean;
  projectSource?: CollaborationProjectSource;
  /**
   * Optional membership source registered at construction. Production leaves
   * this unset until the S03 projection registers itself, so every request
   * is denied by the organization precondition (S20).
   */
  organizationMembershipSource?: OrganizationMembershipSource;
  organizationPrecondition?: OrganizationPrecondition;
  /**
   * S08: the owner's Provider V3 snapshot reader. When present, execution
   * policies, run bindings and the shared-run owner source are constructed and
   * the execution-policy routes serve; without it they report unavailable.
   */
  providerSnapshotReader?: CanonicalProviderSnapshotReader;
  /** S08: organization `collaboration.aiSubmission` projection; absent reads as owner-only. */
  organizationAiSubmission?: OrganizationAiSubmissionSource;
}) {
  await cleanupExpiredArtifacts(options.db, new Date());
  const repository = new CollaborationRepository(options.db, { chatRepository: options.chatRepository });
  const cutoverGuard = new GatewayCollaborationCutover(options.db);
  const participantResolver = options.resolveParticipant && options.resolveInvitationIdentifier
    ? undefined
    : new CollaborationParticipantResolver({
      platformBaseUrl: options.config.platformBaseUrl,
      runtimeId: options.config.runtimeId,
      serviceToken: options.config.serviceToken,
    });
  const resolveParticipant = options.resolveParticipant
    ?? ((actorId: string) => participantResolver!.resolve(actorId));
  const resolveInvitationIdentifier = options.resolveInvitationIdentifier
    ?? ((identifier: string, organizationId: string) => participantResolver!.resolveInvitationIdentifier(identifier, organizationId));
  const organizationMembershipSource = options.organizationMembershipSource
    ?? (options.organizationPrecondition ? undefined : createDefaultMembershipSource(options.config));
  const organizationPrecondition = options.organizationPrecondition
    ?? createOrganizationPrecondition(organizationMembershipSource ? { source: organizationMembershipSource } : {});
  // S04: whole-project preset grants are the V1 membership; the authority resolves them at registration time.
  const capabilities = new CollaborationCapabilityRepository(options.db, { now: () => new Date(), createId: randomUUID });
  const authority = new CollaborationAuthority(repository, { organizationPrecondition, capabilities });
  // S08: one owner-selected source per execution scope, resolved at construction.
  const ownerProviderSnapshots = options.providerSnapshotReader
    ? {
      getSnapshotV3: (_ownerId: string, collaborationChatRoute?: import("../ai-providers/snapshot-read-options.js").CollaborationChatProviderRoute) => options.providerSnapshotReader!.getSnapshot({
        ...(collaborationChatRoute ? { collaborationChatRoute } : {}),
        refresh: true,
        suppressFundedProbes: true,
        includeNativeAccountMetadata: false,
        includeNativeAccountUsage: false,
        signal: AbortSignal.timeout(10_000),
      }),
    }
    : undefined;
  const eligibility = ownerProviderSnapshots
    ? new OwnerAccountEligibility({ snapshots: ownerProviderSnapshots })
    : undefined;
  // The organization's AI-submission enablement comes from the same fixed-deadline
  // membership evidence (S03 seam) unless a caller injects its own source.
  const organizationAiSubmission = options.organizationAiSubmission
    ?? (organizationMembershipSource instanceof OrganizationMembershipClient
      ? organizationAiSubmissionFromMembershipClient(organizationMembershipSource)
      : undefined);
  const executionPolicies = eligibility
    ? new CollaborationExecutionPolicyRepository(options.db, {
      eligibility,
      ...(organizationAiSubmission ? { organizationAiSubmission } : {}),
    })
    : undefined;
  const runBindings = eligibility && executionPolicies
    ? new CollaborationRunBindingRepository(options.db, { eligibility })
    : undefined;
  const ownerSource = eligibility && executionPolicies && runBindings && ownerProviderSnapshots
    ? new SharedRunOwnerSource({
      policies: executionPolicies,
      eligibility,
      bindings: runBindings,
      db: options.db,
      snapshots: ownerProviderSnapshots,
    })
    : undefined;
  // S09: immutable loss reasons and run-control decisions; constructed here so the
  // shared AI runtime, its commands and the request projection share one store.
  const runLoss = new CollaborationRunLossRepository(options.db);
  const verifier = new CollaborationActorProofVerifier({
    runtimeId: options.config.runtimeId,
    keys: options.config.proofKeys ?? {},
    authority,
  });
  // S05: direct transport. The platform relay signs nothing on this path; the
  // home verifies tickets against the platform keys learned at registration,
  // and holds every session. Without registered keys or client origins the
  // direct routes fail closed while the rest keeps serving.
  const runtimeIdentity = await ensureRuntimeIdentity(options.db);
  const confirmationSecret = confirmationKeyFromRuntimeIdentity(runtimeIdentity, options.config.runtimeId);
  let controlClient: CollaborationControlClient | undefined;
  let projectAccessRevocations: ProjectAccessRevocationEnforcer | undefined;
  const directVerifier = new DirectTicketVerifier({
    runtimeId: options.config.runtimeId,
    platformKeys: () => controlClient?.platformKeys() ?? [],
    // Fail closed: no registration or a stale control snapshot denies every ticket exchange.
    controlFresh: () => controlClient?.controlFresh() ?? false,
    allowedClientOrigins: options.config.clientOrigins,
    replay: new DirectReplayCache(),
  });
  // S07 / T039: lease loss releases terminal control, stops bound sandbox runtimes and refuses input.
  let revocationEnforcer: CollaborationRevocationEnforcer | undefined;
  const directSessions = new DirectSessionService({
    verifier: directVerifier,
    authority,
    repository,
    onAdmitted: (session) => revocationEnforcer?.admit(session.scopeId, session.actorId),
    // A pushed denial closes legacy event/terminal sockets for that actor at once; direct sockets subscribe themselves.
    onEnded: (session, reason) => {
      if (reason !== "revoked" && reason !== "denied") return;
      eventRegistry.notifyRevoked(session.scopeId, session.actorId);
      terminalControl?.invalidateActor(session.scopeId, session.actorId);
      terminalEventRegistry?.notifyRevoked(session.scopeId, session.actorId);
    },
    startTimers: options.startTimers !== false,
  });
  const ownerRuntimeSessions = options.config.ownerId
    ? new OwnerRuntimeSessionService({
        verifier: directVerifier, ownerId: options.config.ownerId,
        runtimeId: options.config.runtimeId, organizationPrecondition,
        runtimeGeneration: () => controlClient?.registeredAuthorityGeneration() ?? null,
      })
    : undefined;
  // S07 / T039: lease loss also releases terminal control, stops bound sandbox runtimes and refuses input.
  subscribeSessionRevocations(directSessions, () => revocationEnforcer);
  if (options.config.ownerId && options.config.relayHandle) {
    controlClient = new CollaborationControlClient({
      platformBaseUrl: options.config.platformBaseUrl,
      runtimeId: options.config.runtimeId,
      ownerId: options.config.ownerId,
      relayHandle: options.config.relayHandle,
      serviceToken: options.config.serviceToken,
      identity: { keyId: runtimeIdentity.keyId, publicKey: runtimeIdentity.publicKey },
      sessions: directSessions,
      // A pushed denial ends the actor's grants/activations and evicts their cached membership evidence.
      capabilities,
      ...(organizationMembershipSource && isMembershipEvidenceEvictor(organizationMembershipSource) ? { membership: organizationMembershipSource } : {}),
      onMembershipEnded: (input) => projectAccessRevocations?.membershipEnded(input) ?? Promise.resolve(),
      ...(options.outboxFetch ? { fetchImpl: options.outboxFetch } : {}),
      startTimers: options.startTimers !== false,
    });
  } else {
    console.warn("[collaboration] owner identity or relay handle missing: the home never registers for direct transport");
  }
  const chatScope = new CollaborationChatScopeService(options.db, {
    runtimeId: options.config.runtimeId,
    preflightSecret: confirmationSecret,
    onChatShared: (ownerId, event) => options.chatRepository.publishCommittedExternalOutbox(
      { type: "personal", ownerId }, event),
  });
  const projectTransitions = createProjectTransitionJournal({
    db: options.db,
    chatScope,
    onChatShared: (ownerId, event) => options.chatRepository.publishCommittedExternalOutbox(
      { type: "personal", ownerId }, event),
  });
  const projectFence = createProjectFence({ db: options.db, transitions: projectTransitions });
  let projectLifecycle = options.projectLifecycleDrivers
    ? createCollaborationProjectLifecycle({ db: options.db, ...options.projectLifecycleDrivers })
    : undefined;
  let ownerProjectDeletion: OwnerProjectDeletion | undefined;
  if (projectLifecycle) await projectLifecycle.recoverPending();
  const projectScope = options.projectSource ? new CollaborationProjectScopeService(options.db, {
    runtimeId: options.config.runtimeId,
    preflightSecret: confirmationSecret,
    source: options.projectSource,
  }) : undefined;
  // ENG-490: installed once collaborative apps initialize with the owner home; until then app
  // events carry routing metadata only.
  let resolveAppPresentation: ((appId: string) => Promise<CollaborativeAppPresentation | null>) | undefined;
  const outbox = new CollaborationDirectoryOutbox({
    db: options.db,
    platformBaseUrl: options.config.platformBaseUrl,
    runtimeId: options.config.runtimeId,
    serviceToken: options.config.serviceToken,
    ...(options.outboxFetch ? { fetchImpl: options.outboxFetch } : {}),
    startTimer: options.startTimers,
    resolveAppPresentation: async (appId) => resolveAppPresentation ? resolveAppPresentation(appId) : null,
  });
  const eventRegistry = new CollaborationEventRegistry({
    db: options.db,
    authorize: (scopeId, actorId) => authority.authorize({ scopeId, actorId, action: "read" }),
    startTimers: options.startTimers,
  });
  const chatAdapter = new CollaborationChatAdapter({
    db: options.db,
    authority,
    resolveParticipant,
    onCommitted: (scopeId) => eventRegistry.broadcastScope(scopeId),
  });
  const discussionAdapter = new CollaborationDiscussionAdapter({
    db: options.db,
    authority,
    chatAdapter,
    resolveParticipant,
    onCommitted: (scopeId) => eventRegistry.broadcastScope(scopeId),
  });
  const cleanupTimer = options.startTimers === false ? undefined : setInterval(() => {
    void cleanupExpiredArtifacts(options.db, new Date()).catch((error: unknown) => {
      console.warn("[collaboration] artifact cleanup failed", error instanceof Error ? error.name : "UnknownError");
    });
    // Lapsed grants are withdrawn from discovery here; access already ends at the expiry time.
    void capabilities.expireGrants().catch((error: unknown) => {
      console.warn("[collaboration] grant expiry sweep failed", error instanceof Error ? error.name : "UnknownError");
    });
  }, ARTIFACT_CLEANUP_INTERVAL_MS);
  cleanupTimer?.unref?.();
  let registered = false;
  let closing = false;
  /** The startup Chat-route backfill; shutdown waits for its in-flight batch. */
  let projectChatBackfill: Promise<void> | undefined;
  let chatExecutionAdapter: CollaborationChatExecutionAdapter | undefined;
  let sharedAiRuntime: Awaited<ReturnType<typeof createSharedAiRuntime>> | undefined;
  let hostedStopClient: SharedRuntimeStopClient | undefined;
  const recoverWithoutSharedAi = createSharedChatStopRecovery({ db: options.db, repository: options.chatRepository, client: {
    async stopBoundRuntime(input) {
      if (!hostedStopClient) throw new Error("Hosted runtime Stop is unavailable");
      return hostedStopClient.stopBoundRuntime(input);
    },
  } });
  const confirmSharedRuntimeStopped: import("../chat/active-run-recovery.js").ConfirmSharedRuntimeStopped = (...args) =>
    sharedAiRuntime?.available === true ? sharedAiRuntime.confirmOrphanedRunStopped(...args) : recoverWithoutSharedAi(...args);
  let sharedAiOrchestrator: CanonicalChatOrchestrator | undefined;
  let controlLossWatchdog: ReturnType<typeof startControlLossWatchdog> | undefined;
  let terminalAdapter: CollaborationTerminalAdapter | undefined;
  let terminalControl: TerminalControlCoordinator | undefined;
  let terminalDispatcher: CollaborationTerminalDispatcher | undefined;
  let terminalEventRegistry: CollaborationTerminalEventRegistry | undefined;
  let teamTerminalInputModes: TeamTerminalInputModes | undefined;
  let teamTerminals: TeamTerminalService | undefined;
  let teamComputers: TeamComputerShareService | undefined;
  let teamComputerTimer: ReturnType<typeof setInterval> | undefined;
  let teamTerminalInfo: ((terminalId: string) => Promise<{ name: string; size?: { cols: number; rows: number } } | null>) | undefined;
  let projectSharing: ProjectSharingService | undefined;
  /** Spec 2789 §19: resumable drain of shared work still running when a standalone Chat stops sharing. */
  let chatScopeStopDrain: ChatScopeStopDrain | undefined;
  let projectChatAssignments: ProjectChatAssignmentCoordinator | undefined;
  let projectTransitionCoordinator: ReturnType<typeof createProjectTransitionCoordinator> | undefined;
  let projectGit: ReturnType<typeof createProjectGitBroker> | undefined;
  let projectReadiness: ReturnType<typeof createProjectAccessReadiness> | undefined;
  let projectInventorySource: Pick<ProjectInventoryResourceSource, "listChats" | "getGitSetup"> | undefined;
  let resourceServices: CollaborationResourceServices | undefined;
  let standaloneScope: StandaloneResourceScopeService | undefined;
  let ownerResourceDriver: (CollaborationResourceDriver & { close?(): void }) | undefined;
  let organizationDrive: OrganizationDriveService | undefined;
  let organizationDriveTimer: ReturnType<typeof setInterval> | undefined;
  let collaborativeAppReadiness: CollaborativeAppReadinessRouteDependencies | undefined;
  projectAccessRevocations = new ProjectAccessRevocationEnforcer({
    db: options.db,
    sessions: directSessions,
    drainScope: async (scopeId, actorId) => {
      eventRegistry.notifyScopeRevoked(scopeId, actorId);
      terminalEventRegistry?.notifyScopeRevoked(scopeId, actorId);
      if (actorId === undefined) teamTerminalInputModes?.clearScope(scopeId);
      if (actorId === undefined) teamTerminals?.clearScope(scopeId);
      if (actorId === undefined) terminalControl?.invalidateScope(scopeId);
      else terminalControl?.invalidateActor(scopeId, actorId);
      if (sharedAiRuntime?.available) await sharedAiRuntime.revokeScope(scopeId, actorId);
    },
  });
  function closeResourceServices(): void {
    resourceServices?.uploads?.close();
    ownerResourceDriver?.close?.();
    resourceServices = undefined;
    standaloneScope = undefined;
    ownerResourceDriver = undefined;
  }

  return {
    async resolveChatDeletionScope(owner: { type: "personal" | "organization"; ownerId: string }, chatId: string) {
      const scopes = await options.db.selectFrom("collaboration_scopes").select("id")
        .where("owner_type", "=", owner.type).where("owner_id", "=", owner.ownerId)
        .where("kind", "=", "chat").where("resource_id", "=", chatId)
        .where("lifecycle", "in", ["shared", "archived", "deleting"])
        .where("deleted_at", "is", null).limit(2).execute();
      if (scopes.length > 1) throw new Error("Chat deletion scope conflict");
      return scopes[0]?.id;
    },
    enableProjectDeletion(input: OwnerProjectDeletionDependencies) {
      if (registered || closing || !options.config.ownerId) throw new Error("Project deletion configuration unavailable");
      const deletion = createOwnerProjectDeletion({ ...input, db: options.db,
        ownerId: options.config.ownerId, runtimeId: options.config.runtimeId, organizationPrecondition,
        assertWritable: scopeId => cutoverGuard.assertWritable(scopeId),
        notify: async scopeId => {
          directSessions.revoke({ scopeId });
          await eventRegistry.broadcastScope(scopeId);
        },
      });
      projectLifecycle = { ...deletion.lifecycle, apply: input => {
        if (input.type !== "delete") throw new CollaborationAuthorizationError("unavailable", "Project lifecycle action unavailable");
        return deletion.lifecycle.apply(input);
      } };
      ownerProjectDeletion = deletion;
      return deletion;
    },
    canRecoverProjectDeletion: (project: Parameters<OwnerProjectDeletion["canRecoverLocally"]>[0]) =>
      ownerProjectDeletion?.canRecoverLocally(project) ?? Promise.resolve(false),
    recoverProjectDeletions: () => projectLifecycle?.recoverPending() ?? Promise.resolve({ recovered: 0, failed: 0 }),
    repository,
    capabilities,
    executionPolicies,
    runBindings,
    ownerSource,
    get projectGit() { return projectGit; },
    get projectReadiness() { return projectReadiness; },
    get projectChatAssignments() { return projectChatAssignments; },
    authority,
    organizationPrecondition,
    verifier,
    eventRegistry,
    chatScope,
    chatAdapter,
    discussionAdapter,
    outbox,
    collaborationGuard: chatScope,
    projectTransitions,
    projectFence,
    projectScope,
    directSessions,
    ownerRuntimeSessions,
    directVerifier,
    controlClient,
    /** S07/S09: the live sandbox runtime registry, present only while shared AI is available. */
    get sandboxRuntimes() { return sharedAiRuntime?.available ? sharedAiRuntime.sandboxRuntimes : undefined; },
    get revocationEnforcer() { return revocationEnforcer; },
    projectOperationAdmission: {
      withLegacyAdmission<T>(input: {
        ownerType: "personal" | "organization";
        ownerId: string;
        projectId: string;
        kind: "write" | "run";
      }, operation: () => Promise<T>): Promise<T> {
        return projectFence.withLegacyAdmission({
          ...input,
          authorityRuntimeId: options.config.runtimeId,
        }, () => operation());
      },
    },
    async enableOrganizationDrive(r2: R2Client): Promise<void> {
      if (registered || closing || organizationDrive || !options.config.ownerId) {
        throw new Error("Organization drive cannot be initialized");
      }
      const db = options.db as unknown as Kysely<OrganizationDriveDatabase>;
      await bootstrapOrganizationDriveDatabase(db);
      organizationDrive = new OrganizationDriveService({ db, r2, ownerId: options.config.ownerId,
        runtimeSlot: process.env.MATRIX_RUNTIME_SLOT ?? "primary" });
      if (options.startTimers !== false) {
        organizationDriveTimer = setInterval(() => {
          void organizationDrive?.sweep().catch((error: unknown) => {
            console.warn("[organization-drive] cleanup unavailable", error instanceof Error ? error.name : "UnknownError");
          });
        }, 60_000);
        organizationDriveTimer.unref();
      }
    },
    enableProjectGit(input: {
      driver: ProjectGitDriver & {
        resolveOwnerIdentity(input: { ownerId: string; projectId: string }): Promise<ProjectGitOwnerIdentity>;
      };
      source: Pick<ProjectInventoryResourceSource, "listChats" | "getGitSetup">;
    }): void {
      if (registered || closing || projectGit || projectReadiness) {
        throw new Error("Project Git must be initialized exactly once before route registration");
      }
      const evaluator = new CollaborationCapabilityEvaluator({
        db: options.db, grants: capabilities, organizationPrecondition,
      });
      projectGit = createProjectGitBroker({
        db: options.db,
        driver: input.driver,
        resolveOwnerIdentity: input.driver.resolveOwnerIdentity,
        authorize: async ({ scopeId, actorId, action }) => {
          const context = await authority.authorize({ scopeId, actorId, action: "read" });
          if (context.resourceKind !== "project" || context.scopeId !== context.membershipScopeId) {
            throw new CollaborationAuthorizationError("not_found", "Project scope is unavailable");
          }
          if (action !== "read") await evaluator.requireAction({ scopeId, actorId, action });
          return { ownerId: context.ownerId, projectId: context.resourceId };
        },
      });
      projectReadiness = createProjectAccessReadiness({ repository, source: input.source });
      projectInventorySource = input.source;
    },
    enableSharedResources(input: {
      driver: CollaborationResourceDriver & { close?(): void };
      appsFactory?: (dependencies: {
        db: Kysely<OwnerCollaborationDatabase>;
        authority: CollaborationAuthority;
        catalog: CollaborationResourceCatalog;
        onCommitted(scopeId: string): Promise<void>;
      }) => AppInstanceAdapter;
    }): void {
      if (registered || closing || resourceServices) {
        throw new Error("Shared resources must be initialized exactly once before route registration");
      }
      const catalog = new CollaborationResourceCatalog(options.db);
      const onCommitted = async (scopeId: string) => { eventRegistry.broadcastScope(scopeId); };
      const uploads = createCollaborationUploadStager({ db: options.db, catalog, driver: input.driver, onCommitted });
      try {
        const apps = input.appsFactory?.({ db: options.db, authority, catalog, onCommitted });
        resourceServices = { catalog, driver: input.driver, uploads, ...(apps ? { apps } : {}) };
        standaloneScope = new StandaloneResourceScopeService({ resources: resourceServices,
          runtimeId: options.config.runtimeId, preflightSecret: confirmationSecret });
        ownerResourceDriver = input.driver;
      } catch (error: unknown) {
        uploads.close();
        input.driver.close?.();
        throw error;
      }
    },
    enableCollaborativeAppReadiness(input: {
      ownerId: string;
      homePath: string;
      appRegistry: Pick<AppRegistry, "get">;
      repository: CollaborativeAppReadinessRepository;
      shares: CollaborativeAppShareRepository;
      builds: ImmutableCollaborativeBuildStore;
    }): void {
      if (registered || closing || collaborativeAppReadiness || !resourceServices
        || input.ownerId !== options.config.ownerId) {
        throw new Error("Collaborative app readiness cannot be initialized");
      }
      const resolver = new CollaborativeAppBuildResolver({
        homePath: input.homePath,
        ownerId: input.ownerId,
        appRegistry: input.appRegistry,
        catalog: resourceServices.catalog,
        readiness: input.repository,
        store: input.builds,
      });
      resourceServices.builds = input.builds;
      resolveAppPresentation = createCollaborativeAppPresentationResolver({ homePath: input.homePath });
      collaborativeAppReadiness = {
        ownerId: input.ownerId,
        repository: input.repository,
        evaluator: new CollaborativeAppReadinessEvaluator({
          repository: input.repository,
          verifier: new CollaborativeAppCapabilityVerifier(new CollaborativeAppBuildBehaviorProbe(input.builds)),
        }),
        resolveCurrentBuild: (ownerId, appId, resolveOptions) => resolver.resolve(ownerId, appId, resolveOptions),
        registrationIncarnation: (ownerId, appId) => resolver.registrationIncarnation(ownerId, appId),
        requireOrganizationMembership: async (actorId, organizationId) => {
          await organizationPrecondition.require({ actorId, organizationId });
        },
        share: new CollaborativeAppShareService({
          ownerId: input.ownerId,
          runtimeId: options.config.runtimeId,
          preflightSecret: confirmationSecret,
          catalog: resourceServices.catalog,
          readiness: input.repository,
          shares: input.shares,
          resolveCurrentBuild: (ownerId, appId, resolveOptions) => resolver.resolve(ownerId, appId, resolveOptions),
          resolveOwner: resolveParticipant,
          onStopped: async (scopeId) => {
            directSessions.revoke({ scopeId });
            await eventRegistry.broadcastScope(scopeId);
          },
        }),
      };
    },
    /** Live policy-qualified execution adapter; absent until shared AI is ready. */
    get chatExecutionAdapter() { return sharedAiRuntime?.available === true ? chatExecutionAdapter : undefined; },
    confirmSharedRuntimeStopped,
    get sharedAiCapability() {
      return sharedAiRuntime?.available === true
        ? { generation: sharedAiRuntime.executionGeneration, eligibility: sharedAiRuntime.eligibility }
        : undefined;
    },
    async prepareOwnerAiRouteChange(): Promise<void> {
      if (sharedAiRuntime?.available) await sharedAiRuntime.prepareOwnerRouteChange();
    },
    async enableSharedAi(input: {
      orchestrator: CanonicalChatOrchestrator;
      homePath: string;
      fundedCredentialProvider?: MatrixFundedCredentialProvider;
      fundedAdmission?: FundedAdmissionQueue;
      /** The gateway's one scope-runtime host; shared AI registers on it instead of opening its own broker. */
      host?: ScopeRuntimeHost;
      supervisorSocket?: string;
      brokerSocket?: string;
      fetchImpl?: typeof fetch;
      providerCatalog?: ChatProviderCatalogService;
      codingProviders?: Pick<CodingAgentProviderRegistry, "listProviders">;
      matrixBot?: SharedMatrixBotExtension;
      /** S07: mounts each shared run's authoritative root; without it shared AI stays disabled. */
      sandboxManifests?: SharedChatSandboxManifestSource;
      /** S09: the canonical execution-root resolver used as the default manifest source. */
      executionRoots?: Pick<ChatExecutionRootResolver, "resolve">;
    }): Promise<{ available: boolean }> {
      if (registered || closing || sharedAiRuntime) {
        throw new Error("Shared AI must be initialized exactly once before route registration");
      }
      hostedStopClient = input.host?.client;
      sharedAiOrchestrator = input.orchestrator;
      if (!ownerSource || !executionPolicies) {
        // Fail closed: without the owner's Provider V3 reader there is no execution
        // policy, and no shared run may execute on a default credential.
        console.warn("[collaboration] shared AI disabled: owner source and execution policies are unavailable");
        await chatScope.reconcileExecutionEligibility({ executionGeneration: null, eligibility: null });
        return { available: false };
      }
      sharedAiRuntime = await createSharedAiRuntime({
        db: options.db,
        sanitizeRetryParts: sanitizeSlackSharedRetryParts,
        repository: options.chatRepository,
        chatScope,
        authority,
        verifier,
        eventRegistry,
        orchestrator: input.orchestrator,
        platformBaseUrl: options.config.platformBaseUrl,
        runtimeId: options.config.runtimeId,
        serviceToken: options.config.serviceToken,
        homePath: input.homePath,
        resolveParticipant,
        ...(input.providerCatalog ? { providerCatalog: input.providerCatalog } : {}),
        ...(input.codingProviders ? { codingProviders: input.codingProviders } : {}),
        ...(input.matrixBot ? { matrixBot: input.matrixBot } : {}),
        ownerSource,
        executionPolicies,
        runLoss,
        ...(input.fundedCredentialProvider ? { fundedCredentialProvider: input.fundedCredentialProvider } : {}),
        ...(input.fundedAdmission ? { fundedAdmission: input.fundedAdmission } : {}),
        ...(input.host ? { host: input.host } : {}),
        ...(input.supervisorSocket ? { supervisorSocket: input.supervisorSocket } : {}),
        ...(input.brokerSocket ? { brokerSocket: input.brokerSocket } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
        ...(input.sandboxManifests ? { sandboxManifests: input.sandboxManifests } : {}),
        ...(input.executionRoots ? { executionRoots: input.executionRoots } : {}),
      });
      if (sharedAiRuntime.available) chatExecutionAdapter = sharedAiRuntime.chatExecutionAdapter;
      // S09 / T048: losing the control stream past its lease loses every active
      // shared run. The watchdog fires once per outage episode and never extends authority.
      const control = controlClient;
      if (sharedAiRuntime.available && control) {
        const runtime = sharedAiRuntime;
        controlLossWatchdog = startControlLossWatchdog({
          controlFresh: () => control.controlFresh(),
          onLost: () => runtime.interruptForLoss("control_partition"),
          startTimer: options.startTimers !== false,
        });
      }
      return { available: sharedAiRuntime.available };
    },
    /**
     * S07: the `supported` readiness input for shareable resources. Only projects and
     * Chats execute, so only they need the pinned sandbox policy: they are supported
     * while shared AI runs on a supervisor that advertises it, and unsupported
     * otherwise rather than offered as a run that would fail at launch. Files,
     * folders, app instances and observable terminals execute nothing and stay
     * supported either way, which is the same rule the readiness probe applies.
     */
    async sandboxSupported(subject: ReadinessSubject): Promise<boolean> {
      if (!sandboxRequiredForResourceKind(subject.resourceKind)) return true;
      return sharedAiRuntime?.available === true ? sharedAiRuntime.sandboxSupported(subject) : false;
    },
    /** Runs one control-lease check now (the watchdog's tick) and settles any interruption it starts. */
    async checkSharedAiControlLease(): Promise<void> {
      await controlLossWatchdog?.check();
    },
    /** Spec 2710: the owner's side of team terminals, for the terminal events feed and the owner's own tab input. */
    teamTerminalOwnerFeed(): Pick<TeamTerminalService, "noteOwnerInput" | "onOwnerEntries" | "ownerEntries"> | undefined {
      return teamTerminals;
    },
    enableSharedTerminal(input: {
      registry: ConstructorParameters<typeof CollaborationTerminalAdapter>[0]["registry"];
      runtime: ConstructorParameters<typeof CollaborationTerminalAdapter>[0]["runtime"];
      executionEligibility: ConstructorParameters<typeof CollaborationTerminalAdapter>[0]["executionEligibility"];
      connectOutput: NonNullable<ConstructorParameters<typeof CollaborationTerminalEventRegistry>[0]["connectOutput"]>;
      /** Spec 2710 layer 6: the owner's live tabs, and a new one in the main workspace. */
      listTerminals?(): Promise<string[]>;
      openTerminal?(): Promise<string>;
      /** Spec 2710: the owner's tab name and grid, shown to members under Team. */
      terminalInfo?(terminalId: string): Promise<{ name: string; size?: { cols: number; rows: number } } | null>;
    }): { available: true } {
      if (registered || closing || terminalAdapter) {
        throw new Error("Shared terminal must be initialized exactly once before route registration");
      }
      terminalAdapter = new CollaborationTerminalAdapter({
        repository,
        registry: input.registry,
        runtime: input.runtime,
        runtimeId: options.config.runtimeId,
        executionEligibility: input.executionEligibility,
        preflightSecret: confirmationSecret,
      });
      terminalControl = new TerminalControlCoordinator({
        startTimer: options.startTimers,
        onChanged: ({ scopeId }) => terminalEventRegistry?.publishState(scopeId),
      });
      revocationEnforcer = new CollaborationRevocationEnforcer({
        control: terminalControl,
        // Late-bound: shared AI owns the registry because it owns the supervisor
        // client, and it may be enabled before or after the shared terminal.
        runtimes: {
          stopForActor: (scopeId, actorId) =>
            sharedAiRuntime?.available ? sharedAiRuntime.sandboxRuntimes.stopForActor(scopeId, actorId) : Promise.resolve(0),
        },
      });
      teamTerminalInputModes = new TeamTerminalInputModes({
        onRequestExpired: (scopeId) => teamTerminals?.inputModeChanged(scopeId),
      });
      terminalDispatcher = new CollaborationTerminalDispatcher({
        authority,
        terminal: terminalAdapter,
        control: terminalControl,
        resolveParticipant,
        revocations: revocationEnforcer,
        inputModes: teamTerminalInputModes,
        team: () => teamTerminals,
      });
      terminalEventRegistry = new CollaborationTerminalEventRegistry({
        authorize: (scopeId, actorId) => authority.authorize({ scopeId, actorId, action: "read" }),
        getTerminal: (scopeId, terminalId) => terminalAdapter!.get(scopeId, terminalId),
        projectTerminal: (metadata) => terminalDispatcher!.project(metadata),
        connectOutput: input.connectOutput,
        startTimers: options.startTimers,
      });
      teamTerminalInfo = input.terminalInfo;
      if (input.listTerminals && input.openTerminal && options.config.ownerId) {
        const adapter = terminalAdapter;
        const evaluator = new CollaborationCapabilityEvaluator({ db: options.db, grants: capabilities, organizationPrecondition });
        teamComputers = new TeamComputerShareService({
          db: options.db,
          ownerId: options.config.ownerId,
          listTerminals: input.listTerminals,
          openTerminal: input.openTerminal,
          terminals: {
            preflight: (request) => adapter.preflight(request),
            shareTerminal: (request) => adapter.shareTerminal(request),
            get: (scopeId, terminalId) => adapter.get(scopeId, terminalId),
            setContributorControl: (request) => adapter.setContributorControl(request),
          },
          grants: {
            list: (scopeId) => capabilities.listGrants(scopeId),
            create: (request) => evaluator.createGrant({ ...request, policyVersion: PRESET_POLICY_VERSION }),
            patch: (request) => evaluator.patchGrantPreset(request),
            revoke: (request) => evaluator.revokeGrant(request),
          },
          scopeRevision: async (scopeId) => Number((await repository.getScope(scopeId))?.revision ?? 0),
          committed: async (scopeId) => {
            await eventRegistry.broadcastScope(scopeId);
            await terminalEventRegistry?.reauthorizeScope(scopeId);
          },
        });
        if (options.startTimers !== false) {
          // New tabs on a shared computer are shared within one interval.
          teamComputerTimer = setInterval(() => {
            void teamComputers?.sync().catch((error: unknown) => {
              console.warn("[team-computer] sync failed", error instanceof Error ? error.name : "UnknownError");
            });
          }, 15_000);
          teamComputerTimer.unref?.();
        }
      }
      teamTerminals = new TeamTerminalService({
        registry: terminalEventRegistry,
        inputModes: teamTerminalInputModes,
        resolveParticipant,
      });
      return { available: true };
    },
    async enableSharedProject(input: {
      homePath: string;
      inventorySource: ProjectInventoryResourceSource;
      /** The owner's own name for a project, shown to members of the shared project. */
      projectName?(ownerId: string, projectId: string): Promise<string | null>;
    }): Promise<{ available: true }> {
      if (registered || closing || projectSharing) {
        throw new Error("Shared project must be initialized exactly once before route registration");
      }
      const inventory = createProjectInventoryService({
        homePath: input.homePath,
        source: input.inventorySource,
        confirmationSecret,
      });
      projectTransitionCoordinator = createProjectTransitionCoordinator({
        db: options.db,
        transitions: projectTransitions,
        fence: projectFence,
        inheritance: createProjectInheritanceResolver({
          db: options.db,
          onChatShared: (ownerId, event) => options.chatRepository.publishCommittedExternalOutbox(
            { type: "personal", ownerId }, event),
        }),
        inventory,
      });
      await projectTransitionCoordinator.recover();
      projectChatAssignments = createProjectChatAssignmentCoordinator({
        db: options.db,
        chatRepository: options.chatRepository,
        chatScope,
        shouldContinue: () => !closing,
        onScopeEnded: (scopeId) => { directSessions.revoke({ scopeId }); },
      });
      // Runs beside serving, never before it: a large backlog must not hold the home's start.
      projectChatBackfill = backfillProjectChats(options.db, projectChatAssignments, () => !closing);
      projectSharing = createProjectSharingService({
        db: options.db,
        inventory,
        transitions: projectTransitions,
        ...(input.projectName ? { projectName: input.projectName } : {}),
        onPrepared: (transition) => projectTransitionCoordinator!.schedule(transition.id),
        onUnshared: (input, executor) => projectAccessRevocations!.unshared(input, executor),
        resolveDestination: async ({ scopeId, ownerId, projectId }) => {
          const scope = await options.db.selectFrom("collaboration_scopes")
            .select(["authority_runtime_id", "authority_generation"])
            .where("id", "=", scopeId)
            .where("owner_id", "=", ownerId)
            .where("kind", "=", "project")
            .where("resource_id", "=", projectId)
            .where("deleted_at", "is", null)
            .executeTakeFirst();
          if (!scope || scope.authority_runtime_id !== options.config.runtimeId) {
            throw new Error("ProjectAuthorityUnavailable");
          }
          return {
            runtimeId: options.config.runtimeId,
            authorityGeneration: Number(scope.authority_generation) + 1,
          };
        },
      });
      // The privacy fence is already durable, so retry cleanup beside serving;
      // owner preview also joins/retries the same accepted operation on demand.
      void projectSharing.recoverPendingUnshares().then((result) => {
        if (result.failed > 0) {
          console.warn("[collaboration-project] startup unshare cleanup deferred", { failed: result.failed });
        }
      }, (error: unknown) => {
        console.warn("[collaboration-project] startup unshare recovery unavailable",
          error instanceof Error ? error.name : "UnknownError");
      });
      return { available: true };
    },
    register(input: { app: Hono; upgradeWebSocket: UpgradeWebSocket; teamChatSharesEnabled?: () => Promise<boolean>;
      chatStopRuntime?: SharedRuntimeStopClient }): void {
      if (registered || closing) throw new Error("Collaboration routes are already registered or shutting down");
      registered = true;
      hostedStopClient = input.chatStopRuntime ?? hostedStopClient;
      chatScopeStopDrain = new ChatScopeStopDrain({
        db: options.db,
        cancelSharedRun: async (...args) => {
          if (!sharedAiOrchestrator) throw new Error("Shared execution orchestrator unavailable");
          await sharedAiOrchestrator.cancelSharedRun(...args);
        },
        confirmOrphanedRunStopped: confirmSharedRuntimeStopped,
        settleConfirmedRun: async (owner, work) => {
          // With no shared dispatcher, the mounted drain also owns canonical settlement.
          if (sharedAiOrchestrator) return;
          await options.chatRepository.finishRun(owner, { ...work, outcome: "aborted", sharedRequestState: "interrupted", completedAt: new Date().toISOString() });
        },
        reconcileOwnerRuns: async (owner) => sharedAiOrchestrator?.reconcileActiveRuns(owner),
        startTimer: options.startTimers !== false,
      });
      // A stop that committed before a restart resumes its drain beside serving.
      void chatScopeStopDrain.recoverPending().catch((error: unknown) => {
        console.warn("[collaboration-stop] startup drain recovery deferred", error instanceof Error ? error.name : "UnknownError");
      });
      input.app.route("/", createCollaborationRoutes({
        cutoverGuard,
        runtimeId: options.config.runtimeId,
        verifier,
        directSessions,
        ownerRuntimeSessions,
        authority,
        repository,
        capabilities,
        capabilityEvaluator: new CollaborationCapabilityEvaluator({ db: options.db, grants: capabilities, organizationPrecondition }),
        readinessProbes: createGatewayReadinessProbes({
          repository, chats: options.chatRepository,
          projectSource: () => projectInventorySource,
          sandboxSupported: async (subject) => sharedAiRuntime?.available === true
            ? sharedAiRuntime.sandboxSupported(subject) : false,
          ownerSource: eligibility && executionPolicies
            ? createOwnerSourceReadinessProbes({ policies: executionPolicies, eligibility }) : undefined,
        }),
        chatScope,
        chatAdapter,
        discussionAdapter,
        ...(chatExecutionAdapter ? { chatExecutionAdapter } : {}),
        ...(terminalAdapter ? { terminalAdapter } : {}),
        ...(terminalDispatcher ? { terminalDispatcher } : {}),
        ...(projectLifecycle ? { projectLifecycle } : {}),
        ...(projectScope ? { projectScope } : {}),
        ...(projectSharing ? { projectSharing } : {}),
        ...(projectGit ? { projectGit } : {}),
        ...(projectReadiness ? { projectReadiness } : {}),
        resolveParticipant,
        resolveInvitationIdentifier,
        ...(executionPolicies ? { executionPolicies } : {}),
        ...(resourceServices ? { resources: resourceServices } : {}),
        ...(standaloneScope ? { standaloneScope } : {}),
        ...(teamTerminalInfo ? { teamTerminalInfo } : {}),
        ...(teamComputers ? { teamComputers } : {}),
        ...(organizationDrive ? { organizationDrive } : {}),
        ...(collaborativeAppReadiness ? { collaborativeAppReadiness } : {}),
        ...(input.teamChatSharesEnabled ? { teamChatSharesEnabled: input.teamChatSharesEnabled } : {}),
        chatScopeStopDrain,
        onScopeCommitted: async (scopeId) => {
          await eventRegistry.broadcastScope(scopeId);
          // Spec 2710: a revoked or removed grant closes that member's live terminal at once.
          await terminalEventRegistry?.reauthorizeScope(scopeId);
        },
        onRevoked: (scopeId, actorId) => {
          eventRegistry.notifyRevoked(scopeId, actorId);
          terminalControl?.invalidateActor(scopeId, actorId);
          terminalEventRegistry?.notifyRevoked(scopeId, actorId);
        },
        onRoleChanged: (scopeId, actorId, role) => {
          if (role === "viewer") terminalControl?.invalidateActor(scopeId, actorId);
          void terminalEventRegistry?.publishState(scopeId);
        },
      }));
      input.app.route("/", createCollaborationCutoverRoutes({
        ownerId: options.config.ownerId ?? "",
        runtimeId: options.config.runtimeId,
        platformKeys: () => controlClient?.platformKeys() ?? [],
        controlFresh: () => controlClient?.controlFresh() ?? false,
        cutover: cutoverGuard,
        drainRuns: (key) => drainActiveSharedRunsForCutover({
          db: options.db, scopeId: key.scopeId, ownerId: key.ownerId,
          orchestrator: {
            cancelSharedRun: async (...args) => {
              if (!sharedAiOrchestrator) throw new Error("Shared execution orchestrator unavailable");
              await sharedAiOrchestrator.cancelSharedRun(...args);
            },
          },
        }),
      }));
      registerCollaborationEventWebSocketRoute({
        app: input.app,
        upgradeWebSocket: input.upgradeWebSocket,
        verifier,
        authority,
        registry: eventRegistry,
      });
      input.app.route("/", createDirectSessionRoutes({ sessions: directSessions, ownerRuntimeSessions }));
      registerCollaborationDirectWebSocketRoutes({
        app: input.app,
        upgradeWebSocket: input.upgradeWebSocket,
        verifier: directVerifier,
        sessions: directSessions,
        authority,
        events: eventRegistry,
        ...(terminalDispatcher && terminalEventRegistry && terminalControl
          ? { terminal: { dispatcher: terminalDispatcher, registry: terminalEventRegistry, control: terminalControl } }
          : {}),
      });
      void controlClient?.start().catch((error: unknown) => {
        console.warn("[collaboration] control client start failed", error instanceof Error ? error.name : "UnknownError");
      });
      if (terminalAdapter && terminalDispatcher && terminalControl && terminalEventRegistry) {
        registerCollaborationTerminalWebSocketRoute({
          app: input.app,
          upgradeWebSocket: input.upgradeWebSocket,
          verifier,
          authority,
          dispatcher: terminalDispatcher,
          registry: terminalEventRegistry,
          control: terminalControl,
        });
      }
    },
    /**
     * Synchronous fence for a startup fallback that cannot wait for a full
     * drain: refuse new registrations and work, stop every timer and detach
     * adapters/registries so nothing dispatches against dependencies the
     * caller is about to destroy. Effective and idempotent even when
     * shutdown() has already started and is still awaiting a drain: every
     * detach below is safe to repeat, so a timed-out shutdown cannot leave a
     * registry or adapter attached. Async drains are started best-effort.
     */
    fence(): void {
      closing = true;
      if (cleanupTimer) clearInterval(cleanupTimer);
      if (organizationDriveTimer) clearInterval(organizationDriveTimer);
      // The control-loss watchdog stops before anything else drains. It reads control
      // freshness and calls interruptForLoss, so a watchdog that outlives the control
      // client's drain reads an ordinary shutdown as a partition and marks healthy runs
      // interrupted.
      controlLossWatchdog?.stop();
      controlLossWatchdog = undefined;
      // The control client is drained first: its frames revoke sessions, evict membership
      // evidence and end grants, so it must stop before the registries detach and the
      // verifier shuts down. Its drain is synchronous, like this fence.
      controlClient?.fence();
      // Direct sessions drain next, in the same order shutdown() uses: ending them notifies
      // the event and terminal registries through the end hooks, which the lines below detach.
      directSessions.fence();
      // Resource services close after the *synchronous* drains above, whose end hooks reach
      // the catalog and file driver. The detached drains below, owner runtime sessions
      // included, are fire-and-forget because this fence cannot await: they may still settle
      // after this line. shutdown() awaits each one and so closes resources strictly last.
      closeResourceServices();
      const drainingSharedAi = sharedAiRuntime;
      sharedAiRuntime = undefined;
      chatExecutionAdapter = undefined;
      eventRegistry.shutdown();
      terminalEventRegistry?.shutdown();
      terminalEventRegistry = undefined;
      if (teamComputerTimer) clearInterval(teamComputerTimer);
      teamComputerTimer = undefined;
      teamComputers = undefined;
      teamTerminals?.close();
      teamTerminals = undefined;
      teamTerminalInputModes?.clear();
      teamTerminalInputModes = undefined;
      terminalControl?.close();
      terminalControl = undefined;
      terminalDispatcher = undefined;
      terminalAdapter = undefined;
      const drainingTransitions = projectTransitionCoordinator;
      projectTransitionCoordinator = undefined;
      projectSharing = undefined;
      projectChatAssignments = undefined;
      participantResolver?.shutdown();
      verifier.shutdown();
      void ownerRuntimeSessions?.shutdown();
      const drainingStops = chatScopeStopDrain;
      chatScopeStopDrain = undefined;
      for (const [name, drain] of [
        ["stop sharing drain", () => drainingStops?.shutdown()],
        ["shared AI", () => drainingSharedAi?.shutdown()],
        ["project transitions", () => drainingTransitions?.shutdown()],
        ["directory outbox", () => outbox.shutdown()],
      ] as const) {
        void Promise.resolve().then(drain).catch((error: unknown) => {
          console.warn(`[collaboration] fenced ${name} drain failed`, error instanceof Error ? error.name : "UnknownError");
        });
      }
    },
    async shutdown(): Promise<void> {
      if (closing) return;
      closing = true;
      if (cleanupTimer) clearInterval(cleanupTimer);
      // The control-loss watchdog stops before anything else drains. It reads control
      // freshness and calls interruptForLoss, so a watchdog that outlives the control
      // client's drain reads an ordinary shutdown as a partition and marks healthy runs
      // interrupted.
      controlLossWatchdog?.stop();
      controlLossWatchdog = undefined;
      // The backfill stops at its next batch boundary; let that batch commit before the database goes.
      await projectChatBackfill;
      await controlClient?.shutdown();
      await directSessions.shutdown();
      // Owner runtime sessions drain with the other session registries, before any resource
      // teardown, because ending them runs the same end hooks.
      await ownerRuntimeSessions?.shutdown();
      // Resource services close after every drain: sessions ending above still reach the
      // catalog and the file driver through their end hooks, so tearing these down first
      // would pull them out from under a notify that is still in flight.
      closeResourceServices();
      // Stop-sharing drains finish their pass before the shared runtime they cancel through goes away;
      // anything left stays accepted and resumes on the next start.
      await chatScopeStopDrain?.shutdown();
      chatScopeStopDrain = undefined;
      await sharedAiRuntime?.shutdown();
      sharedAiRuntime = undefined;
      chatExecutionAdapter = undefined;
      eventRegistry.shutdown();
      terminalEventRegistry?.shutdown();
      terminalEventRegistry = undefined;
      if (teamComputerTimer) clearInterval(teamComputerTimer);
      teamComputerTimer = undefined;
      teamComputers = undefined;
      teamTerminals?.close();
      teamTerminals = undefined;
      teamTerminalInputModes?.clear();
      teamTerminalInputModes = undefined;
      terminalControl?.close();
      terminalControl = undefined;
      terminalDispatcher = undefined;
      terminalAdapter = undefined;
      await projectTransitionCoordinator?.shutdown();
      projectTransitionCoordinator = undefined;
      projectSharing = undefined;
      projectChatAssignments = undefined;
      await outbox.shutdown();
      participantResolver?.shutdown();
      verifier.shutdown();
    },
  };
}

async function cleanupExpiredArtifacts(
  db: Kysely<OwnerCollaborationDatabase>,
  now: Date,
): Promise<void> {
  const cutoff = now.toISOString();
  await db.deleteFrom("collaboration_exports").where("id", "in", (query) => query
    .selectFrom("collaboration_exports").select("id")
    .where("expires_at", "<=", cutoff).orderBy("expires_at", "asc")
    .limit(ARTIFACT_CLEANUP_BATCH_SIZE)).execute();
  await sql`
    DELETE FROM collaboration_operations
    WHERE (scope_id, actor_id, client_request_id, operation_kind) IN (
      SELECT scope_id, actor_id, client_request_id, operation_kind
      FROM collaboration_operations
      WHERE expires_at <= ${cutoff}
        AND status IN ('completed', 'failed')
      ORDER BY expires_at ASC
      LIMIT ${ARTIFACT_CLEANUP_BATCH_SIZE}
    )
  `.execute(db);
}

/**
 * S03: the platform's Clerk membership projection is the only membership
 * source. Any configuration problem leaves no source registered, which the
 * S20 precondition treats as "deny everything".
 */
function createDefaultMembershipSource(config: GatewayCollaborationConfig): OrganizationMembershipSource | undefined {
  try {
    return new OrganizationMembershipClient({
      platformBaseUrl: config.platformBaseUrl,
      runtimeId: config.runtimeId,
      serviceToken: config.serviceToken,
    });
  } catch (error: unknown) {
    console.warn("[collaboration] organization membership source unavailable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}

export type GatewayCollaborationRuntime = Awaited<ReturnType<typeof createGatewayCollaboration>>;

/**
 * Projects shared before their Chats had routes are published at start, so members can open
 * those Chats without the owner sharing again. A failure is logged and retried at the next start;
 * it never blocks the home from serving.
 */
async function backfillProjectChats(
  db: Parameters<typeof publishMissingProjectChatRoutes>[0],
  assignments: ProjectChatAssignmentCoordinator,
  shouldContinue: () => boolean,
): Promise<void> {
  try {
    await assignments.backfill();
    await publishMissingProjectChatRoutes(db, { shouldContinue });
  } catch (error: unknown) {
    console.warn("[collaboration-project] Chat assignment backfill failed", error instanceof Error ? error.name : "UnknownError");
  }
}
