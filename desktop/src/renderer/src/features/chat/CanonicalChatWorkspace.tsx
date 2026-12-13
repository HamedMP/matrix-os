import { DesktopForkProvenance, useDesktopChatBranching, useDesktopChatMemorySwitch } from "./use-desktop-chat-branching"; import { useDesktopRecoveryFork } from "./use-desktop-row-fork";
import { useDesktopNotificationView } from "../../lib/notification-view";
import { PROJECT_SETUP_COMPOSER_CLASS, projectSetupDetailPresentation, projectSetupControlsMessageId } from "@matrix-os/ui";
import { useDesktopProjectSetup } from "../project/use-desktop-project-setup";
import { useDesktopProjectSlashScope } from "../project/desktop-project-slash-scope";
import { SourceChatRoutines } from "./SourceChatRoutines";
import { browserRetryTarget } from "@matrix-os/ui/browser-runs";
import { useDesktopPlanReply } from "./use-desktop-plan-reply";
import { createComposerAcknowledgement } from "./composer-acknowledgement";
import { useComposerSendHandoff } from "./use-composer-send-handoff";
import { useChatSubmissionError } from "./use-chat-submission-error";
import { BrowserPermissionReviewProvider, BrowserPermissionReminder, canonicalChatRunHarnessLabel } from "@matrix-os/ui";
import { canonicalChatExecutionControls, canonicalChatFollowUp } from "@matrix-os/contracts";
import { chatAttachmentComposerPolicy, PLAN_INTERACTION_MODE, planAwaitingApproval, subscribeToChatMemoryRemembered, useChatComposerFocusRequest, useChatMemoryRememberedTick, type ChatMemoryRememberedSubscribe } from "@matrix-os/ui";
import { QUEUED_EDIT_PLACEHOLDER, queuedTurnEditParts, queuedTurnEditText, queuedTurnStillQueued } from "@matrix-os/ui";
import { openChatProviderSettings } from "./open-chat-provider-settings";
import { openAgentResourceSettings, openProviderSettings } from "../settings/open-provider-settings";
import { useIntegrations } from "../integrations/integrations-store";
import { useProviderPreferences } from "../settings/provider-preferences";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { projectContext } from "./canonical-project-context";
import { useBotDraftNavigation } from "./use-bot-draft-navigation";
import { CanonicalChatIdentityGate } from "./CanonicalChatIdentityGate";
import { CanonicalNewChatContent } from "./CanonicalNewChatContent";
import { desktopProviderIdentityKey } from "../../lib/provider-settings-identity";
import { canonicalComposerSelectionIsAvailable } from "./canonical-composer-state";
import {
  isChatUnread,
  chatReadAction,
  CanonicalSharedChatPanel,
  BotChatPanel, BotModelRecoveryProvider, botSetupReview,
  BotComposerControls,
  useDirectBotBinding, useBotExecution, botSubmissionParts,
  BotDraftRecoveryPanel,
  sharedChatMembershipFromProjection,
} from "@matrix-os/ui";
import type { ChatAgentDraftRequest } from "@matrix-os/ui";
import { createChatMentionRequestTracker, ChatAdmissionUnconfirmed, CHAT_ADMISSION_UNCONFIRMED } from "@matrix-os/ui";
import { ChatMentionControls, useChatMentionPermission } from "@matrix-os/ui";
import { BotDetailsContext, BotHeaderBindingContext, BotHeaderContext, useSurfaceChromeHost } from "../desktop-shell/SurfaceChrome";
import { ChatSharingButton } from "./ChatSharingButton";
import { Button, ChatContextMenu } from "@matrix-os/ui";
import { openChatWebLink } from "./chat-web-navigation";
import type {
  CanonicalChatClient,
  CanonicalChatEventConnectionState,
  CanonicalChatEventSource,
  CanonicalChatInvalidation,
} from "../../lib/canonical-chat-client";
import type {
  AgentProviderSummary,
  CanonicalChatMessagePart,
  CanonicalChatDetailResponse,
  CanonicalProviderCatalog,
  CanonicalChatQueuedTurn,
} from "@matrix-os/contracts";
import { ChatApprovalDock, SupervisedToolApprovalBar } from "@matrix-os/ui";
import { pendingSupervisedTool, supervisedToolCallbacks } from "./supervised-tool-approval-wiring";
import { DesktopChatApprovalScope } from "./DesktopChatApprovalScope";
import { useDesktopReplyMeta } from "./desktop-reply-meta";
import { Plus, Search } from "@renderer/lib/hugeicons";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { CHAT_CONTENT_WIDTH_CLASS } from "../../components/conversation/layout";
import { cn } from "../../lib/cn";
import type { ConversationActionPresentation } from "../../components/conversation/presentation";
import { normalizeDesktopEditorPath } from "../editor/desktop-editor-store";
import { useChatFileNavigation } from "../work/ChatFileNavigation";
import { useSideChatDraft } from "../work/WorkSurfaceRuntime";
import { resolveChatInspectorTargetForRun, resolveWorkFilesScope } from "../work/work-files-scope";
import type { ApiClient } from "../../lib/api";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { createDesktopCollaborationApi } from "../../lib/collaboration";
import { useCodingAgentWorkspace } from "../../stores/coding-agent-workspace";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { AttachmentPreviewRow } from "./attachments/AttachmentPreviewRow";
import { useConversationAttachments } from "./attachments/use-conversation-attachments";
import { useMatrixAttachmentControls } from "./attachments/use-matrix-attachment-controls";
import { CanonicalChatIndex } from "./CanonicalChatIndex";
import { DeleteConversationDialog } from "./DeleteConversationDialog";
import { canonicalChatPresentation } from "./canonical-chat-presentation";
import { canonicalChatInputParts, canonicalChatTitle } from "./canonical-chat-submission";
import { createLegacyGlobalProviderCatalog } from "./canonical-composer-adapter";
import { chatSendFailureMessage } from "./chat-send-error";
import { useChatProviderCatalog } from "./chat-provider-catalog";
import { searchGlobalChatResources } from "./chat-resource-search";
import ConversationContextPicker from "./ConversationContextPicker";
import {
  SharedChatComposer,
  type SharedChatComposerSubmission,
} from "./SharedChatComposer";
import { SharedChatSurface } from "./SharedChatSurface";
import { DesktopSharedChatPanel } from "./DesktopSharedChatPanel";
import { QueuedTurnsPanel, type QueuedTurnAction } from "./QueuedTurnsPanel";
import { useCanonicalChatRouteController } from "./use-canonical-chat-route-controller";
import { isHistoricalWorktreeMissing } from "./canonical-chat-turn-admission";
import { useCanonicalComposerSelection } from "./use-canonical-composer-selection";
import { useProviderSetup } from "./use-provider-setup";
import { useCreateAppRequest } from "../../stores/create-app-request";
import { desktopComposerDraftIdentity, useChatComposerDrafts } from "./use-chat-composer-drafts";
import { useChatAgentDraftRequest } from "./use-chat-agent-draft-request";
import { QueuedTurnEditContext } from "./QueuedTurnEditContext";
import { useImportedChatAssets } from "./use-imported-chat-assets";
import { useChatArtifactActions } from "./use-chat-artifact-actions";
import { useChatCredentialDisclosure } from "./use-chat-credential-disclosure";
import { ChatCredentialDisclosure } from "./ChatCredentialDisclosure";
import { chatElectronPreviewWorktree, isChatElectronPreviewDraft, type StageChatWorktreeDraft } from "./ChatElectronPreview";
import { canSendBackgroundMacCheck, isMacTerminalProbeDraft } from "./ChatMacTerminalProbe";
import { ChatWorktreeActions } from "./ChatWorktreeActions";
import { isMacVerificationReceiptRun } from "../../../../shared/chat-electron-preview";
import { MATCHING_MAC_BUILD } from "../../../../shared/chat-electron-preview-ipc";
import type { MacVerificationDraft, MacVerificationSubmission } from "./ChatMacVerification";
import { macVerificationWorkflowParts } from "./mac-verification-workflow";
import type { ComposerMentionAction } from "./ComposerMentionActions";

type ChatWorktree = NonNullable<ReturnType<typeof chatElectronPreviewWorktree>>;

type WorktreeDraft = {
  scope: string;
  identity: string;
  text: string;
  root: ChatWorktree;
  expiresAt?: number;
  backgroundTargetId?: string;
};

const EMPTY_PROVIDER_SUMMARIES: AgentProviderSummary[] = [];


function subscribeToAgentConnectionChanges(refresh: () => void): () => void {
  return useIntegrations.subscribe((current, previous) => {
    if (current.connections !== previous.connections) refresh();
  });
}

export function CanonicalChatWorkspace(props: ComponentProps<typeof CanonicalChatWorkspaceContent>) {
  return <BrowserPermissionReviewProvider><CanonicalChatWorkspaceContent {...props}/></BrowserPermissionReviewProvider>;
}

// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- The pre-existing workspace coordinates the canonical Chat controller, composer, credential disclosure and shared routes; this change only removes live-share callbacks. Splitting it belongs in a focused refactor.
function CanonicalChatWorkspaceContent({
  api,
  client,
  projectId,
  initialChatId,
  initialView,
  sharedScopeId,
  sharedHeaderContainer,
  onSharedChatMetadata,
  onSharedChatUnavailable,
  draftRequest,
  onDraftConsumed,
  projectLabel,
  active,
  live = active,
  externalNavigation = false,
  catalog,
  inspector,
  renderInspector,
  inspectorExclusive = false,
  onProjectChanged,
  onActiveChatChanged,
  eventSource,
}: {
  api?: ApiClient;
  client: CanonicalChatClient;
  projectId: string | null;
  initialChatId?: string;
  initialView?: "index" | "draft" | "conversation";
  sharedScopeId?: string;
  sharedHeaderContainer?: HTMLElement | null;
  onSharedChatMetadata?: (metadata: { title: string; role: "owner" | "editor" | "viewer" }) => void;
  /** The recipient's shared scope ended; the view is already cleared. */
  onSharedChatUnavailable?: (scopeId: string) => void;
  draftRequest?: ChatAgentDraftRequest | null;
  onDraftConsumed?: (id: number) => void;
  projectLabel?: string;
  active: boolean;
  live?: boolean;
  externalNavigation?: boolean;
  catalog?: CanonicalProviderCatalog;
  inspector?: ReactNode;
  renderInspector?: (detail: CanonicalChatDetailResponse) => ReactNode;
  inspectorExclusive?: boolean;
  onProjectChanged?: (chatId: string, projectId: string | null, title: string) => void;
  onActiveChatChanged?: (chatId: string | null, title?: string) => void;
  eventSource?: Pick<CanonicalChatEventSource, "subscribe">;
}) {
  const [permissionModeRequest, setPermissionModeRequest] = useState(0);
  const [modelPickerRequest, setModelPickerRequest] = useState(0);
  const actorId = useConnection((state) => state.userId);
  const authStatus = useConnection((state) => state.status);
  const authGeneration = useConnection((state) => state.authGeneration);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const subscribeConnection = useCallback((notify: () => void) => {
    const source = eventSource as Partial<CanonicalChatEventSource> | undefined;
    const subscription = source?.subscribeConnectionState?.(notify);
    return () => subscription?.dispose();
  }, [eventSource]);
  const getConnection = useCallback((): CanonicalChatEventConnectionState => (
    (eventSource as Partial<CanonicalChatEventSource> | undefined)?.connectionState?.() ?? "idle"
  ), [eventSource]);
  const chatConnection = useSyncExternalStore(subscribeConnection, getConnection, getConnection);
  const [credentialSuspendedChatId, setCredentialSuspendedChatId] = useState<string | null>(null);
  const explicitSharedRoute = Boolean(sharedScopeId);
  const collaborationApi = useMemo(
    () => createDesktopCollaborationApi(platformHost),
    [platformHost],
  );
  const [mentionRequests] = useState(createChatMentionRequestTracker);
  const projects = useBoard((state) => state.projects);
  const fileNavigation = useChatFileNavigation();
  const chromeHost = useSurfaceChromeHost();
  const botHeaderContainer = useContext(BotHeaderContext);
  const frameDetailsContainer = useContext(BotDetailsContext);
  const reportBotHeaderBinding = useContext(BotHeaderBindingContext);
  const [botDetailsContainer, setBotDetailsContainer] = useState<HTMLElement | null>(null);
  const fallbackCatalog = useMemo(
    () => createLegacyGlobalProviderCatalog({ hasProject: projects.length > 0 }),
    [projects.length],
  );
  const liveCatalog = useChatProviderCatalog(fallbackCatalog, {
    api: api ?? null,
    active: live && !explicitSharedRoute,
  });
  const providerCatalog = catalog ?? liveCatalog.catalog;
  const providerCatalogLoading = !catalog && liveCatalog.initialLoading;
  const onCredentialInvalidation = useCallback((event: CanonicalChatInvalidation) => {
    if (event.type !== "chat.changed"
      || (event.eventType !== "chat.updated" && event.eventType !== "chat.deleted")) return;
    // A share conversion changes the Chat row. Flush plaintext before the
    // controller starts its potentially delayed canonical detail refresh.
    flushSync(() => setCredentialSuspendedChatId(event.chatId));
    if (event.eventType === "chat.deleted") return;
    void client.getDetail(event.chatId, { limit: 1 }).then((fresh) => {
      if (fresh.record.chat.collaboration || fresh.record.chat.lifecycle !== "active") return;
      setCredentialSuspendedChatId((current) => current === event.chatId ? null : current);
    }).catch((error: unknown) => {
      // Keep disclosure suspended until a fresh private-owner read succeeds.
      console.warn("[chat] credential refresh failed", error instanceof Error ? error.name : "UnknownError");
    });
  }, [client]);
  const admissionIdentity = useConnection(desktopProviderIdentityKey);
  const controller = useCanonicalChatRouteController({
    admissionIdentity,
    client,
    projectId,
    active: live && !explicitSharedRoute,
    initialChatId,
    autoSelectFirst: false,
    externalNavigation,
    eventSource,
    onInvalidation: onCredentialInvalidation,
  });
  const [botEventRevision, setBotEventRevision] = useState(0);
  useEffect(() => {
    if (!live || !eventSource) return;
    const subscription = eventSource.subscribe((event) => {
      if (event.type === "chat.changed" && event.chatId === controller.activeChatId
        && /^(?:interaction\.|bot\.)/.test(event.eventType)) {
        setBotEventRevision((revision) => revision + 1);
      }
    });
    return () => subscription.dispose();
  }, [live, eventSource, controller.activeChatId]);
  const [globalView, setGlobalView] = useState<"index" | "draft" | "conversation">(
    initialView ?? (initialChatId ? "conversation" : "index"),
  );
  const routedComposerChatId = externalNavigation
    ? initialChatId ?? controller.activeChatId
    : controller.activeChatId ?? initialChatId;
  const draftRetentionIdentity = useConnection(state => state.status === "signed-in" && state.userId
    ? desktopComposerDraftIdentity(state) : undefined);
  const {
    text: draft,
    revision: draftRevision,
    updateIfUnchanged: updateDraftIfUnchanged,
    restoreIfEmpty: restoreDraftIfEmpty,
    referenceTokens,
    requestIdentity: draftRequestIdentity,
    draftProjectId,
    setText: setDraft,
    setReferenceTokens,
    setDraftProjectId,
    prepareNewChatDraft,
    removeChatDraft,
    seedChatDraft,
  } = useChatComposerDrafts({
    clientIdentity: client,
    retentionIdentity: draftRetentionIdentity,
    chatId: routedComposerChatId,
    projectId,
    conversation: globalView === "conversation",
  });
  const draftScope = globalView === "conversation" && routedComposerChatId
    ? `chat:${routedComposerChatId}` : `new:${projectId ?? "global"}`;
  const chatWorktree = controller.detail && chatElectronPreviewWorktree(controller.detail);
  const verificationDraftScope = JSON.stringify([admissionIdentity, draftScope, draftRevision]);
  const projectCheckoutScope = JSON.stringify([verificationDraftScope, controller.detail?.record.projectId]);
  const [checkout, setCheckout] = useState<{
    client: typeof client;
    scope: string;
    revision: number;
    worktreeId: string;
    selected: boolean;
  } | null>(null);
  const currentCheckout = checkout?.client === client && checkout.scope === projectCheckoutScope ? checkout : null;
  const checkoutMatchesHistory = currentCheckout !== null && currentCheckout.worktreeId === chatWorktree?.worktreeId
    && currentCheckout.revision === controller.detail?.record.chat.revision;

  const pendingChatReply = () => controller.pendingDraft(verificationDraftScope);
  const worktreeDraft = useRef<WorktreeDraft | null>(null);
  const mentionResources = referenceTokens.flatMap((token) => token.type === "resource" ? [token.resource] : []);
  const [query, setQuery] = useState("");
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [composerAction, setComposerAction] = useState<"queue" | "edit" | null>(null);
  const [queuePendingAction, setQueuePendingAction] = useState<{
    queuedTurnId: string;
    action: QueuedTurnAction;
  } | null>(null);
  const [optimisticQueuedTurns, setOptimisticQueuedTurns] = useState<CanonicalChatQueuedTurn[] | null>(null);
  const [editingQueuedTurn, setEditingQueuedTurn] = useState<CanonicalChatQueuedTurn | null>(null);
  const [localComposerFocusRequestId, setLocalComposerFocusRequestId] = useState(0);
  const sideDraft = useSideChatDraft();
  const sideDraftRequest = sideDraft?.pending;
  useEffect(() => {
    if (!active || !sideDraftRequest || sideDraftRequest.chatId !== routedComposerChatId) return;
    setDraft(current => current.trim() ? `${current}\n\n${sideDraftRequest.text}` : sideDraftRequest.text);
    setLocalComposerFocusRequestId(value => value + 1);
    sideDraft?.consume(sideDraftRequest.id);
  }, [active, routedComposerChatId, setDraft, sideDraftRequest, sideDraft]);
  const previousRoute = useRef({ initialChatId, initialView, projectId });
  const reportedChatId = useRef<string | null>(initialChatId ?? null);
  const submissionSequence = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useChatAgentDraftRequest({ request: draftRequest, eligible: active && !initialChatId && initialView !== "conversation" && !explicitSharedRoute,
    prepare: prepareNewChatDraft, showDraft: () => setGlobalView("draft"),
    focus: () => setLocalComposerFocusRequestId((requestId) => requestId + 1), onConsumed: onDraftConsumed });
  const runtimeSummary = useCodingAgentWorkspace((state) => state.summary);
  const runtimeStatus = useCodingAgentWorkspace((state) => state.status);
  const composerFocusRequestId = useCodingAgentWorkspace((state) => state.composerFocusRequestId);
  const refreshRuntimeSummary = useCodingAgentWorkspace((state) => state.refresh);
  const handleProviderSetup = useProviderSetup(
    runtimeSummary?.providers ?? EMPTY_PROVIDER_SUMMARIES,
    refreshRuntimeSummary,
    api ?? null,
  );
  const executionControls = useMemo(() => controller.detail ? canonicalChatExecutionControls({
    chatId: controller.detail.record.chat.id, currentSelection: controller.detail.record.chat.currentSelection, runs: controller.detail.runs,
  }) : undefined, [controller.detail]);
  const { selection: providerSelection, onSelectionChange, scopeReady: providerSelectionScopeReady } = useCanonicalComposerSelection({
    catalog: providerCatalog,
    catalogReady: Boolean(catalog || liveCatalog.status === "ready" || liveCatalog.status === "error"),
    initializeImmediately: Boolean(catalog),
    chatId: controller.detail?.record.chat.id ?? null,
    // The project a new Chat is submitted to (see submitTurn below), so its project default applies.
    projectId: draftProjectId ?? projectId,
    currentSelection: controller.detail?.record.chat.currentSelection,
    executionControls,
    macReceiptRunId: controller.detail && executionControls
      && isMacVerificationReceiptRun(controller.detail, executionControls.runId) ? executionControls.runId : undefined,
    boundInstanceId: controller.detail?.record.providerBinding?.instanceId,
  });
  const providerPreferencesHydrated = useProviderPreferences(state => state.hydrated);
  const botBinding = useDirectBotBinding(explicitSharedRoute ? undefined : routedComposerChatId ?? undefined, client.agents);
  const directBotId = botBinding.agentId;
  useEffect(() => {
    if (explicitSharedRoute || !routedComposerChatId || !reportBotHeaderBinding) return;
    return reportBotHeaderBinding({ chatId: routedComposerChatId, client, status: botBinding.status, agentId: directBotId });
  }, [explicitSharedRoute, routedComposerChatId, client, reportBotHeaderBinding, botBinding.status, directBotId]);
  const botExecution = useBotExecution(directBotId, client.agents, providerCatalog, botEventRevision);
  const botIdentityUnknown = botBinding.status === "loading" || botBinding.status === "error" || botExecution.loading || Boolean(botExecution.error);
  const botPresentation = botExecution.presentation;
  const attachmentPolicy = chatAttachmentComposerPolicy(providerCatalog, directBotId ? botExecution.agent?.selection : providerSelection, botPresentation?.kind === "recipe");
  const attachmentDraftScope = JSON.stringify([draftScope, draftRequestIdentity, draftProjectId]);
  const attachments = useConversationAttachments(controller.activeChatId, api ?? null, attachmentPolicy.error);
  const [submissionError, setSubmissionError] = useChatSubmissionError(draftScope, draftRevision, attachments.items.map(item => item.localId));
  const sendHandoff = useComposerSendHandoff(attachments.items);
  const selection = botIdentityUnknown ? null : directBotId ? botPresentation ? { ...botPresentation.selection, options: botPresentation.selection.options ?? [], interactionMode: botPresentation.interactionMode, permissionMode: botPresentation.permissionMode } : null : providerSelection;
  const botRouteAvailable = !botIdentityUnknown && (directBotId ? Boolean(botPresentation?.available) : canonicalComposerSelectionIsAvailable(providerCatalog, selection));
  const permissionResources = directBotId ? [...mentionResources, ...botExecution.consentResources] : mentionResources;
  const mentionPermission = useChatMentionPermission(routedComposerChatId ?? `new:${projectId ?? "global"}`, permissionResources,
    selection?.permissionMode ?? "supervised", draftRequestIdentity);
  const selectionAvailable = botRouteAvailable && (!botPresentation?.requiresFullAccess || mentionPermission.confirmed);
  const submissionSelectionKey = JSON.stringify([selection, selectionAvailable, mentionPermission.permissionMode]);
  // A committed settings change ends preparation even if those settings are restored before it settles.
  const submissionSelection = useMemo(() => ({ key: submissionSelectionKey }), [submissionSelectionKey]);
  const composerOwner = useRef({
    client, draftScope, draftRevision, identity: admissionIdentity, worktree: chatWorktree, submissionSelection,
  });
  useLayoutEffect(() => {
    composerOwner.current = {
      client, draftScope, draftRevision, identity: desktopProviderIdentityKey(useConnection.getState()), worktree: chatWorktree, submissionSelection,
    };
  });
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [workspaceLayout, setWorkspaceLayout] = useState<"wide" | "narrow">("wide");
  const createAppRequest = useCreateAppRequest((state) => state.request);
  const clearCreateAppRequest = useCreateAppRequest((state) => state.clear);

  useEffect(() => {
    if (!active || !createAppRequest) return;
    prepareNewChatDraft({ text: createAppRequest.prompt });
    setGlobalView("draft");
    clearCreateAppRequest(createAppRequest.id);
  }, [active, clearCreateAppRequest, createAppRequest, prepareNewChatDraft]);

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width !== "number") return;
      setWorkspaceLayout(width < 720 ? "narrow" : "wide");
    });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!api || explicitSharedRoute || runtimeStatus !== "idle") return;
    void refreshRuntimeSummary();
  }, [api, explicitSharedRoute, refreshRuntimeSummary, runtimeStatus]);

  useLayoutEffect(() => {
    const previous = previousRoute.current;
    if (
      previous.initialChatId === initialChatId
      && previous.initialView === initialView
      && previous.projectId === projectId
    ) return;
    previousRoute.current = { initialChatId, initialView, projectId };
    if (initialView === "draft") reportedChatId.current = initialChatId ?? null;
    setGlobalView(initialView ?? (initialChatId ? "conversation" : "index"));
  }, [initialChatId, initialView, projectId]);

  useLayoutEffect(() => {
    submissionSequence.current += 1;
    setUploadingAttachments(false);
    setComposerAction(null);
    setQueuePendingAction(null);
    setOptimisticQueuedTurns(null);
    setEditingQueuedTurn(null);
    setSubmissionError(null);
  }, [client]);

  useEffect(() => {
    setOptimisticQueuedTurns(null);
  }, [controller.activeChatId]);

  useEffect(() => {
    const record = controller.detail?.record;
    const routedChatId = initialChatId ?? controller.activeChatId;
    // A parent-owned draft route can arrive one effect before the previous
    // detail is cleared. Only explicit draft actions may promote a Chat, and
    // a conversation route may only report the detail for its routed Chat.
    if (initialView === "draft"
      || !record
      || record.chat.id !== routedChatId
      || reportedChatId.current === record.chat.id) return;
    reportedChatId.current = record.chat.id;
    onActiveChatChanged?.(record.chat.id, record.chat.title);
  }, [controller.activeChatId, controller.detail?.record, initialChatId, initialView, onActiveChatChanged]);

  const composerProjectId = controller.detail ? controller.detail.record.projectId ?? null : draftProjectId;
  const slashRecord = routedComposerChatId && controller.detail?.record.chat.id === routedComposerChatId
    ? controller.detail.record : undefined;
  const slashProjectId = routedComposerChatId ? slashRecord?.projectId ?? projectId : draftProjectId;
  const slashActiveRunId = slashRecord?.activeRun?.runId;
  const slashRuns = slashRecord ? controller.detail?.runs : undefined;
  const slashRun = slashActiveRunId ? slashRuns?.find(run => run.id === slashActiveRunId) : slashRuns?.at(-1);
  const projectSlashScope = useDesktopProjectSlashScope(slashProjectId ?? undefined, Boolean(
    live && !explicitSharedRoute && !sharedScopeId && !directBotId && !botIdentityUnknown && !editingQueuedTurn
    && authStatus === "signed-in" && actorId
    && (!routedComposerChatId || (slashRecord?.chat.ownerScope.type === "personal"
      && slashRecord.chat.ownerScope.ownerId === actorId && !slashRecord.chat.collaboration))
    && (!slashActiveRunId || slashRun)
    && (!slashRun?.executionRoot || slashRun.executionRoot.kind === "project"),
  ));
  const context = projectContext(
    composerProjectId ?? undefined,
    projects,
    projectLabel,
  );
  const activeRun = controller.detail?.record.activeRun;
  const setupReview = botSetupReview(controller.detail);
  const projectedSharedChat = sharedChatMembershipFromProjection(controller.detail?.record.chat.collaboration);
  const projectSetup = useDesktopProjectSetup({ api, projectId: slashProjectId ?? null, chatId: routedComposerChatId,
    live, eligible: Boolean(slashProjectId && !directBotId && !explicitSharedRoute && !projectedSharedChat && (!slashRun?.executionRoot || slashRun.executionRoot.kind === "project")),
    selection: selectionAvailable ? selection : null,
    selectionLoading: providerCatalogLoading || (!routedComposerChatId && !providerSelection && !providerPreferencesHydrated),
    openChat: (id, title) => selectChat(id, title), refresh: () => { void controller.refresh(); } });
  const nativeChatChecksActive = active && !inspectorExclusive && !projectSetup.active && !projectSetup.introductionVisible
    && !botIdentityUnknown && !directBotId
    && authStatus === "signed-in" && routedComposerChatId === controller.detail?.record.chat.id;
  const activeRunRecord = activeRun
    ? controller.detail?.runs.find((run) => run.id === activeRun.runId)
    : undefined;
  const visibleChatId = active && !explicitSharedRoute && !inspectorExclusive && globalView === "conversation"
    && controller.detail?.record.chat.id === routedComposerChatId ? routedComposerChatId ?? null : null;
  useDesktopNotificationView(visibleChatId, Boolean(activeRun), authStatus === "signed-in");
  const canSteerActiveRun = activeRunRecord?.capabilitySnapshot.steering === "same_run";
  const serverQueuedTurns = controller.detail?.queuedTurns ?? [];
  const queuedTurns = optimisticQueuedTurns ?? serverQueuedTurns;
  const composerHasContext = referenceTokens.length > 0 || attachments.items.length > 0;
  const composerHasInput = Boolean(draft.trim() || referenceTokens.length || sendHandoff.visibleAttachments.length);
  const canStageWorktreeDraft = nativeChatChecksActive && !activeRun && !editingQueuedTurn
    && !uploadingAttachments && !composerHasContext;
  const stageWorktreeDraft: StageChatWorktreeDraft | undefined = !canStageWorktreeDraft ? undefined : (
    text, root, queryDraft, expiresAt, backgroundTargetId,
  ) => {
    const current = composerOwner.current;
    if (!routedComposerChatId || current.client !== client || current.draftScope !== draftScope
      || current.draftRevision !== draftRevision || draft !== queryDraft
      || current.identity !== desktopProviderIdentityKey(useConnection.getState())
      || current.identity !== admissionIdentity || current.worktree?.projectId !== root.projectId
      || current.worktree.worktreeId !== root.worktreeId
      || !seedChatDraft(routedComposerChatId, text, { text: queryDraft, revision: draftRevision })) return false;
    worktreeDraft.current = { scope: draftScope, identity: admissionIdentity, text, root, expiresAt, backgroundTargetId };
    setLocalComposerFocusRequestId(requestId => requestId + 1);
    return true;
  };
  const discardWorktreeDraft = (text: string) => {
    const staged = worktreeDraft.current;
    if (staged?.text !== text || staged.scope !== draftScope || staged.identity !== admissionIdentity) return;
    worktreeDraft.current = null;
    setDraft(current => current === text ? "" : current);
  };
  const shownTranscript = controller.displayTranscript;
  const transcript = shownTranscript ? canonicalChatPresentation({
    ...(shownTranscript.kind === "detail"
      ? projectSetupDetailPresentation(shownTranscript.detail, projectSetup.draft) : shownTranscript.transcript),
    streamedMessageIds: controller.streamedMessageIds,
    harnessLabel: (run) => canonicalChatRunHarnessLabel(run, providerCatalog),
  }) : [];
  const planReply = useDesktopPlanReply({ detail: controller.detail, turns: transcript, activeRun: Boolean(activeRun), draft, setDraft,
    inPlanMode: !directBotId && selectionAvailable && selection?.interactionMode === PLAN_INTERACTION_MODE,
    focusComposer: () => setLocalComposerFocusRequestId((requestId) => requestId + 1) });
  const setupMessageId = projectSetup.draft ? projectSetupControlsMessageId(projectSetup.draft, transcript.flatMap(turn =>
    turn.final?.kind === "message" ? [{ id: turn.final.id, role: turn.final.role, runId: turn.runIds?.at(-1) }] : [])) : undefined;
  const pendingTool = pendingSupervisedTool(transcript);
  const followUp = globalView === "conversation" && !explicitSharedRoute && !directBotId
    && !editingQueuedTurn && !pendingTool && !sendHandoff.visibleAttachments.length
    && slashRecord && controller.detail
    ? canonicalChatFollowUp(controller.detail)
    : undefined;
  const privateOwner = controller.detail?.record.chat.ownerScope;
  const existingFilesScope = slashRecord && controller.detail ? resolveWorkFilesScope(controller.detail, projects) : null;
  const draftAttachmentProject = !routedComposerChatId
    ? projects.find(project => project.id === draftProjectId || project.slug === draftProjectId)
    : undefined;
  const matrixAttachments = useMatrixAttachmentControls({
    api: api ?? null,
    scopeKey: attachmentDraftScope,
    project: existingFilesScope?.kind === "project" ? existingFilesScope : draftAttachmentProject
      ? { kind: "project", projectId: draftAttachmentProject.slug, label: draftAttachmentProject.name, chatId: "attachment-picker" }
      : undefined,
    enabled: Boolean(active && live && attachmentPolicy.enabled && !inspectorExclusive && !botIdentityUnknown
      && !explicitSharedRoute && !projectedSharedChat
      && (!routedComposerChatId || (slashRecord && privateOwner?.type === "personal" && privateOwner.ownerId === actorId))),
    locked: uploadingAttachments || controller.status === "loading",
    queue: attachments,
    deviceInput: fileInputRef,
    validate: attachmentPolicy.error,
  });
  const credentialScopeKey = active && live && api && authStatus === "signed-in" && actorId
    && privateOwner?.type === "personal" && privateOwner.ownerId === actorId
    && !sharedScopeId && !projectedSharedChat && chatConnection === "open"
    && credentialSuspendedChatId !== controller.detail?.record.chat.id
    && controller.detail?.record.chat.lifecycle === "active"
    ? `${actorId}\u0000${authGeneration}\u0000${runtimeSlot}\u0000${controller.detail.record.chat.id}` : null;
  const credentialDisclosure = useChatCredentialDisclosure({ client, detail: controller.detail, scopeKey: credentialScopeKey });
  const artifactActions = useChatArtifactActions(api, controller.detail, projects);
  // A memory saved mid-reply shows its Remembered card at once (spec 2783 R15), from the owner chat stream.
  const subscribeRemembered = useMemo<ChatMemoryRememberedSubscribe | null>(() => (eventSource
    ? (chatId, listener) => subscribeToChatMemoryRemembered(eventSource, chatId, (notice) => listener(notice.memoryId)) : null), [eventSource]);
  const remembered = useChatMemoryRememberedTick(subscribeRemembered, controller.detail?.record.chat.id ?? null);
  const branchingActions = useDesktopChatBranching(api, controller.detail?.record.chat.id ?? null, () => { void controller.refresh(); }, { lastMessageId: controller.detail?.messages.at(-1)?.id, messageCount: controller.detail?.messages.length ?? 0, remembered });
  const memorySwitch = useDesktopChatMemorySwitch(api, controller.detail?.record.chat.id ?? null);
  const importedAssets = useImportedChatAssets(api, controller.detail?.record.chat.id);

  useEffect(() => {
    if (!editingQueuedTurn || !controller.detail) return;
    if (!queuedTurnStillQueued(editingQueuedTurn, controller.detail.record.chat.id, queuedTurns)) setEditingQueuedTurn(null);
  }, [controller.detail, editingQueuedTurn, queuedTurns]);
  const loadChatImage = useCallback((src: string) => {
    if (!api) return Promise.reject(new Error("ChatUnavailable"));
    if (/^\/api\/chats\/[^/]+\/imports\/assets\//.test(src)) return importedAssets.loadImportedImage(src);
    return api.getBlob(src, { maxBytes: 8 * 1024 * 1024 });
  }, [api, importedAssets.loadImportedImage]);
  const copyText = useCallback(async (text: string) => {
    if (!navigator.clipboard?.writeText) throw new Error("ClipboardUnavailable");
    await navigator.clipboard.writeText(text);
  }, []);
  // Figma 34.12: copy · model · run time under each settled reply, in Studio only.
  const renderMessageMeta = useDesktopReplyMeta(controller.detail, providerCatalog, copyText);
  const retryTurn = controller.retryTurn;
  const browserRetry = useMemo(() => browserRetryTarget(controller.detail), [controller.detail]);
  const submitApproval = controller.submitApproval;
  const modelPickerAvailable = botPresentation?.kind !== "recipe";
  const recoverInNewChatRef = useRef<() => void>(() => undefined);
  // "Fork with another model" (spec 2783 R1) keeps a provider-locked conversation; null when the flags are off.
  const recoverInForkRef = useRef<(chatId: string, title: string) => void>(() => undefined);
  const recoveryFork = useDesktopRecoveryFork(api, controller.detail, (record) => recoverInForkRef.current(record.chat.id, record.chat.title));
  const recoveryForkRef = useRef(recoveryFork);
  useLayoutEffect(() => { recoveryForkRef.current = recoveryFork; });
  const performTranscriptAction = useCallback(async (action: ConversationActionPresentation) => {
    if (action.kind === "retry") {
      const admitted = await retryTurn(action.turnId);
      if (!admitted) throw new Error("RetryUnavailable");
      return;
    }
    if (action.kind === "recovery") {
      if (action.recovery === "open_setup_terminal") openProviderSettings();
      else if (action.recovery === "select_provider") setModelPickerRequest((request) => request + 1);
      // Awaited, so a failed fork rejects and the notice shows its error and keeps the action.
      else if (action.recovery === "fork_chat" && recoveryForkRef.current) await recoveryForkRef.current();
      else recoverInNewChatRef.current();
      return;
    }
    if (action.kind === "approval") {
      const submitted = await submitApproval(action.requestId, action.decision, action.browserChoice);
      if (!submitted) throw new Error("ApprovalUnavailable");
      return;
    }
    throw new Error("UnsupportedConversationAction");
  }, [retryTurn, submitApproval]);
  const canPerformTranscriptAction = useCallback((action: ConversationActionPresentation) => (
    action.kind === "retry" || action.kind === "approval"
    || (action.kind === "recovery" && (action.recovery !== "select_provider" || modelPickerAvailable)
      && (action.recovery !== "fork_chat" || recoveryFork !== null))
  ), [modelPickerAvailable, recoveryFork]);
  const activeProjectSlug = projects.find((project) => (
    project.id === composerProjectId || project.slug === composerProjectId
  ))?.slug;
  const resourceSearch = useCallback(async (resourceQuery: string) => {
    const results = await Promise.allSettled([
      api ? searchGlobalChatResources(api, activeProjectSlug ?? null, resourceQuery) : Promise.resolve([]),
      client.agents?.search(resourceQuery, routedComposerChatId ?? undefined).then((result) => result.enabled ? result.resources : []) ?? Promise.resolve([]),
    ]);
    return results.flatMap((result) => {
      if (result.status === "fulfilled") return result.value.filter((resource) => (
        !editingQueuedTurn || (resource.kind !== "agent" && resource.kind !== "chat")
      ));
      console.warn("[chat] Resource search unavailable");
      return [];
    });
  }, [activeProjectSlug, api, client.agents, routedComposerChatId, editingQueuedTurn]);
  const resources = projects.map((project) => ({
    kind: "project" as const,
    id: project.id ?? project.slug,
    label: project.name,
  }));

  const moveProject = async (targetProjectId: string | null) => {
    const runtimeGeneration = captureRuntimeGeneration();
    const moved = await controller.moveProject(targetProjectId);
    if (
      moved
      && isCurrentRuntimeGeneration(runtimeGeneration)
      && targetProjectId !== projectId
    ) onProjectChanged?.(moved.chat.id, targetProjectId, moved.chat.title);
  };

  const resolveSubmissionParts = async (
    submission: SharedChatComposerSubmission,
    isCurrentSubmission: () => boolean,
  ): Promise<CanonicalChatMessagePart[] | null> => {
    const uploaded = await attachments.uploadAll();
    if (!isCurrentSubmission() || (submission.projectSkill && (
      submission.projectSkill.projectId !== slashProjectId || !submission.projectSkill.isCurrent()
    ))) return null;
    if (!uploaded.ok) {
      setSubmissionError(chatSendFailureMessage(uploaded.error));
      return null;
    }
    const uploadedParts: CanonicalChatMessagePart[] = uploaded.attachments.flatMap((attachment) => (
      attachment.path
        ? [{
            type: "attachment_reference" as const,
            attachmentId: attachment.id,
            kind: attachment.kind === "image" ? "image" as const : "file" as const,
            label: attachment.label,
            ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
            ...(attachment.sizeBytes !== undefined ? { sizeBytes: attachment.sizeBytes } : {}),
            ownerReference: attachment.path,
          }]
        : []
    ));
    const parts = [...canonicalChatInputParts(submission), ...uploadedParts];
    return parts.length > 0 ? parts : null;
  };

  const submit = async (submission: SharedChatComposerSubmission, verification?: MacVerificationDraft) => {
    if (projectSetup.active) {
      if (await projectSetup.answer(submission.text)) updateDraftIfUnchanged(draftRevision, { text: "", referenceTokens: [] });
      return;
    }
    if (
      projectSetup.introductionVisible
      || !selection
      || (!directBotId && providerCatalogLoading)
      || !selectionAvailable
      || (activeRun && !mentionResources.length)
      || uploadingAttachments
      || matrixAttachments.pending
    ) return;
    const terminalRequest = isMacTerminalProbeDraft(submission.text);
    const previewRequest = isChatElectronPreviewDraft(submission.text);
    if (terminalRequest && (attachments.items.length || referenceTokens.length)) {
      setSubmissionError("Remove attachments and references before sending a Mac terminal check.");
      return;
    }
    const attachmentError = attachmentPolicy.error(attachments.items.map(item => item.file));
    if (attachmentError) { setSubmissionError(chatSendFailureMessage(attachmentError)); return; }
    setSubmissionError(null);
    const runtimeGeneration = captureRuntimeGeneration();
    const providerCatalogGeneration = useConnection.getState().providerCatalogGeneration;
    const sequence = ++submissionSequence.current;
    const owner = composerOwner.current;
    const isSameOwner = () => (
      isCurrentRuntimeGeneration(runtimeGeneration)
      && composerOwner.current.client === owner.client
      && composerOwner.current.draftScope === owner.draftScope
      && desktopProviderIdentityKey(useConnection.getState()) === owner.identity
    );
    const isCurrentOwner = () => sequence === submissionSequence.current && isSameOwner();
    const isCurrentSubmission = () => isCurrentOwner()
      && composerOwner.current.draftRevision === draftRevision
      && composerOwner.current.submissionSelection === owner.submissionSelection
      && useConnection.getState().providerCatalogGeneration === providerCatalogGeneration;
    const submittedAttachmentIds = attachments.items.map((item) => item.localId);
    const pendingReply = pendingChatReply();
    let verificationSubmission: MacVerificationSubmission | undefined;
    let verificationUnconfirmed = false;
    let handoff: ReturnType<typeof sendHandoff.begin> | undefined;
    setUploadingAttachments(true);
    try {
      const parts = await resolveSubmissionParts(submission, isCurrentSubmission);
      if (!parts || !isCurrentSubmission()) return;
      // Confirmation can settle the original request while the retry prepares its parts.
      if (pendingReply && pendingReply.requestId !== pendingChatReply()?.requestId) return;
      const worktreeRequest = terminalRequest || previewRequest;
      const requestedRoot = worktreeRequest || verification ? composerOwner.current.worktree : null;
      const staged = worktreeDraft.current;
      if (worktreeRequest && (!requestedRoot || staged?.text !== submission.text || staged.scope !== draftScope
        || staged.identity !== owner.identity || staged.root.projectId !== requestedRoot.projectId
        || staged.root.worktreeId !== requestedRoot.worktreeId || (staged.expiresAt !== undefined && staged.expiresAt <= Date.now()))) {
        setSubmissionError(terminalRequest
          ? "The Mac terminal draft or approval changed. Clear the draft and request a new check."
          : "The worktree selection changed. Clear the draft and request a new Electron preview.");
        return;
      }
      if (worktreeRequest && staged?.backgroundTargetId) {
        const authorized = requestedRoot && routedComposerChatId
          && await canSendBackgroundMacCheck(routedComposerChatId, requestedRoot.worktreeId, staged.backgroundTargetId);
        if (!isCurrentSubmission() || worktreeDraft.current !== staged) return;
        if (!authorized) {
          setSubmissionError(terminalRequest
            ? "The background Mac check approval changed. Clear the draft and start a new check."
            : "The background Mac approval changed. Clear the draft and request a new approval.");
          return;
        }
      }
      const chatInput = {
        parts: directBotId ? botSubmissionParts(parts, botExecution.consentResources) : parts,
        selection: {
          instanceId: selection.instanceId,
          model: selection.model,
          ...(selection.options.length > 0 ? { options: selection.options } : {}),
        },
        interactionMode: submission.interactionMode ?? selection.interactionMode,
        permissionMode: mentionPermission.permissionMode, ...(submission.replyToMessageId ? { replyTo: { messageId: submission.replyToMessageId } } : {}),
      };
      const draftKey = JSON.stringify([verificationDraftScope, chatInput]);
      const ordinaryReply = !directBotId && !verification && !submission.projectSkill
        && !worktreeRequest && !permissionResources.length;
      // The tracked request retains its explicit root even if native verification was canceled.
      const executionRoot = requestedRoot ?? pendingReply?.requestedExecutionRoot;
      const plainReply = ordinaryReply && parts.every(part => part.type === "text");
      const selectedCheckout = !pendingReply && plainReply && currentCheckout?.selected && checkoutMatchesHistory
        && chatWorktree && controller.canOfferProjectCheckout(chatInput, chatWorktree, currentCheckout.revision);
      const checkoutProjectId = executionRoot?.kind === "project" ? executionRoot.projectId
        : selectedCheckout ? controller.detail?.record.projectId : undefined;
      const input = {
        ...chatInput,
        parts: !directBotId && (verification || pendingReply?.requestedExecutionRoot?.kind === "worktree")
          ? macVerificationWorkflowParts(parts) : chatInput.parts,
        ...(executionRoot ? { executionRoot }
          : submission.projectSkill ? { executionRoot: { kind: "project" as const, projectId: submission.projectSkill.projectId } }
          : checkoutProjectId ? { executionRoot: { kind: "project" as const, projectId: checkoutProjectId } } : {}),
      };
      const retryingVerification = verification && pendingReply?.requestedExecutionRoot?.kind === "worktree";
      if (pendingReply && ((!ordinaryReply && !retryingVerification) || !pendingReply.matches(input))) {
        setSubmissionError("Restore this pending reply’s settings to retry it, or edit the draft to send a new reply.");
        return;
      }
      if (verification) {
        if (!worktreeRequest && !submission.projectSkill && !permissionResources.length
          && requestedRoot?.projectId === verification.worktree.projectId && requestedRoot.worktreeId === verification.worktree.worktreeId) {
          const compatible = pendingReply ? true : await verification.checkCompatibility();
          if (!isCurrentSubmission() || compatible === undefined) return;
          if (!compatible) {
            setSubmissionError(`${MATCHING_MAC_BUILD} Choose Cancel verification to send without this check.`);
            return;
          }
          const prepared = verification.beginSubmission(draftKey, submission.text.trim(), Boolean(pendingReply));
          if (prepared === "draft-changed") {
            setSubmissionError("Choose Cancel verification before sending the edited message.");
            return;
          }
          verificationSubmission = prepared;
        }
        if (!verificationSubmission) {
          setSubmissionError("The Mac verification selection changed. Select Mac Verification again.");
          return;
        }
      }
      const chatRevision = controller.detail?.record.chat.revision;
      if (plainReply && !pendingReply && !checkoutProjectId && api && chatWorktree && chatRevision !== undefined
        && controller.canOfferProjectCheckout(input, chatWorktree, chatRevision)) {
        const slug = projects.find(project => project.id === chatWorktree.projectId)?.slug
          ?? projects.find(project => project.slug === chatWorktree.projectId)?.slug;
        if (slug) {
          const isCurrentWorktree = () => isCurrentSubmission()
            && controller.canOfferProjectCheckout(input, chatWorktree, chatRevision);
          const missing = await isHistoricalWorktreeMissing(api, slug, chatWorktree, isCurrentWorktree);
          if (!isCurrentWorktree()) return;
          if (missing) {
            setCheckout({ client, scope: projectCheckoutScope, revision: chatRevision,
              worktreeId: chatWorktree.worktreeId, selected: false });
            return;
          }
        }
      }
      if (!isCurrentSubmission()) return;
      const requestScope = routedComposerChatId ?? `new:${projectId ?? "global"}`;
      const attempt = pendingReply ? undefined : mentionRequests.resolve(client, requestScope,
        permissionResources.length ? input : { ...input, draftRevision }, "send");
      const clientRequestId = pendingReply?.requestId ?? attempt?.clientRequestId;
      if (plainReply && currentCheckout && !checkoutProjectId) {
        setCheckout(current => current === currentCheckout ? null : current);
      }
      const settleRequest = () => {
        if (clientRequestId) mentionRequests.accepted(requestScope, clientRequestId);
        if (checkoutProjectId) setCheckout(current => current === currentCheckout ? null : current);
      };
      const acknowledgeAccepted = createComposerAcknowledgement({
        runtimeGeneration, identity: owner.identity, retained: draftRetentionIdentity !== undefined,
        client: owner.client, currentClient: () => composerOwner.current.client,
        settle: () => {
          settleRequest();
          mentionPermission.confirm(false);
          submission.projectSkill?.onAccepted();
          updateDraftIfUnchanged(draftRevision, { text: "", referenceTokens: [] });
          for (const id of submittedAttachmentIds) attachments.remove(id);
        },
      });
      // The draft leaves the composer when its pending message shows, and comes back if not admitted.
      handoff = sendHandoff.begin({
        attachmentIds: submittedAttachmentIds,
        clear: () => { if (!isCurrentOwner()) return false; updateDraftIfUnchanged(draftRevision, { text: "", referenceTokens: [] }); return true; },
        // The same ownership fence as acknowledgement: never write into another client, auth or runtime.
        restore: createComposerAcknowledgement({
          runtimeGeneration, identity: owner.identity, retained: draftRetentionIdentity !== undefined,
          client: owner.client, currentClient: () => composerOwner.current.client,
          settle: () => restoreDraftIfEmpty(draftRevision, { text: draft, referenceTokens }),
        }),
        settle: acknowledgeAccepted,
      });
      const admitted = attempt?.operation === "queue"
        ? await controller.queueTurn({ ...input, clientRequestId }, handoff.accepted)
        : await controller.submitTurn({ ...input, clientRequestId }, canonicalChatTitle(submission), draftProjectId, handoff.accepted, settleRequest,
          verificationSubmission && verification ? {
            draftKey: verificationDraftScope,
            confirmed: (receipt) => { if (isSameOwner()) verificationSubmission?.accept(receipt.run); },
            unconfirmed: () => { verificationUnconfirmed = isCurrentOwner(); },
          } : ordinaryReply && routedComposerChatId ? { draftKey: verificationDraftScope } : undefined, handoff.shown);
      if (!admitted) handoff.rejected();
      if (!admitted || !isCurrentOwner()) return;
      if ("record" in admitted) {
        reportedChatId.current = admitted.record.chat.id;
        const admittedProjectId = admitted.record.projectId ?? null;
        if (admittedProjectId !== projectId && onProjectChanged) {
          onProjectChanged(admitted.record.chat.id, admittedProjectId, admitted.record.chat.title);
        } else {
          onActiveChatChanged?.(admitted.record.chat.id, admitted.record.chat.title);
        }
        setGlobalView("conversation");
        setDraftProjectId(admittedProjectId);
      }
    } catch (error) {
      handoff?.rejected();
      console.warn("[chat] Submission unavailable", error instanceof Error ? error.name : "UnknownError");
      if (isCurrentOwner()) setSubmissionError(error instanceof ChatAdmissionUnconfirmed ? CHAT_ADMISSION_UNCONFIRMED : chatSendFailureMessage("submission_failed"));
    } finally {
      if (!verificationUnconfirmed) verificationSubmission?.finish();
      if (sequence === submissionSequence.current) setUploadingAttachments(false);
    }
  };

  const submitQueueAction = async (submission: SharedChatComposerSubmission) => {
    if (
      (!activeRun && !editingQueuedTurn && !mentionResources.length)
      || !controller.detail
      || !selection
      || (!directBotId && providerCatalogLoading)
      || !selectionAvailable
      || composerAction
      || uploadingAttachments
      || matrixAttachments.pending
    ) return;
    const attachmentError = attachmentPolicy.error(attachments.items.map(item => item.file));
    if (attachmentError) { setSubmissionError(chatSendFailureMessage(attachmentError)); return; }
    const runtimeGeneration = captureRuntimeGeneration();
    const providerCatalogGeneration = useConnection.getState().providerCatalogGeneration;
    const sequence = ++submissionSequence.current;
    const owner = composerOwner.current;
    const isCurrentOwner = () => (
      sequence === submissionSequence.current
      && isCurrentRuntimeGeneration(runtimeGeneration)
      && composerOwner.current.client === owner.client
      && composerOwner.current.draftScope === owner.draftScope
      && desktopProviderIdentityKey(useConnection.getState()) === owner.identity
    );
    const isCurrentSubmission = () => isCurrentOwner()
      && composerOwner.current.draftRevision === draftRevision
      && composerOwner.current.submissionSelection === owner.submissionSelection
      && useConnection.getState().providerCatalogGeneration === providerCatalogGeneration;
    const submittedAttachmentIds = attachments.items.map((item) => item.localId);
    setComposerAction(editingQueuedTurn ? "edit" : "queue");
    setUploadingAttachments(true);
    try {
      const parts = await resolveSubmissionParts(submission, isCurrentSubmission);
      if (!parts || !isCurrentSubmission()) return;
      const updatedParts = editingQueuedTurn ? queuedTurnEditParts(editingQueuedTurn, parts) : parts;
      const input = {
        parts: directBotId ? botSubmissionParts(updatedParts, botExecution.consentResources) : updatedParts,
        selection: { instanceId: selection.instanceId, model: selection.model, ...(selection.options.length ? { options: selection.options } : {}) },
        interactionMode: submission.interactionMode ?? selection.interactionMode, permissionMode: mentionPermission.permissionMode, ...(submission.replyToMessageId ? { replyTo: { messageId: submission.replyToMessageId } } : {}),
        ...(submission.projectSkill ? { executionRoot: { kind: "project" as const, projectId: submission.projectSkill.projectId } } : {}),
      };
      const requestScope = routedComposerChatId ?? `new:${projectId ?? "global"}`;
      const attempt = permissionResources.length ? mentionRequests.resolve(client, requestScope, input, "queue") : undefined;
      const clientRequestId = attempt?.clientRequestId;
      const acknowledgeAccepted = createComposerAcknowledgement({
        runtimeGeneration, identity: owner.identity, retained: draftRetentionIdentity !== undefined,
        client: owner.client, currentClient: () => composerOwner.current.client,
        settle: () => {
          if (clientRequestId) mentionRequests.accepted(requestScope, clientRequestId);
          mentionPermission.confirm(false);
          submission.projectSkill?.onAccepted();
          updateDraftIfUnchanged(draftRevision, { text: "", referenceTokens: [] });
          for (const id of submittedAttachmentIds) attachments.remove(id);
        },
      });
      const queueing = !editingQueuedTurn && attempt?.operation !== "send";
      const queued = queueing ? await controller.queueTurn({ ...input, clientRequestId }, acknowledgeAccepted) : null;
      const response = editingQueuedTurn
        ? await controller.updateQueuedTurn(editingQueuedTurn.id, updatedParts, acknowledgeAccepted)
        : queueing
          ? queued
          : await controller.submitTurn({ ...input, clientRequestId }, canonicalChatTitle(submission), draftProjectId ?? projectId, acknowledgeAccepted);
      if (!isCurrentOwner()) return;
      if (!response) return;
      setEditingQueuedTurn(null);
      // Figma 5.12 Steer now, as on Web: the admitted queued turn moves into the active run. A refused steer leaves
      // it queued after this turn (the controller reports the failure).
      const steerTarget = submission.steerActiveRun && canSteerActiveRun && queued && !queued.alreadyClaimed ? queued.queuedTurn.id : null;
      if (steerTarget) {
        const steering = { queuedTurnId: steerTarget, action: "steer" as const };
        setQueuePendingAction(steering);
        // Clear only this steer's marker: a newer queue action may own the slot by now.
        try { await controller.steerQueuedTurn(steerTarget); }
        finally { setQueuePendingAction(current => current === steering ? null : current); }
      }
    } catch (error) {
      console.warn("[chat] Queue submission unavailable", error instanceof Error ? error.name : "UnknownError");
      if (isCurrentOwner()) setSubmissionError(error instanceof ChatAdmissionUnconfirmed ? CHAT_ADMISSION_UNCONFIRMED : chatSendFailureMessage("submission_failed"));
    } finally {
      if (sequence === submissionSequence.current) {
        setComposerAction(null);
        setUploadingAttachments(false);
      }
    }
  };

  const reorderQueuedTurns = async (queuedTurnIds: string[], movedQueuedTurnId: string) => {
    if (queuePendingAction || editingQueuedTurn) return;
    const ordered = [...queuedTurns].sort((left, right) => left.position - right.position);
    if (queuedTurnIds.length !== ordered.length
      || queuedTurnIds.some((queuedTurnId) => !ordered.some((turn) => turn.id === queuedTurnId))) return;
    const byId = new Map(ordered.map((turn) => [turn.id, turn]));
    setOptimisticQueuedTurns(queuedTurnIds.map((queuedTurnId, index) => ({
      ...byId.get(queuedTurnId)!,
      position: index + 1,
    })));
    setQueuePendingAction({ queuedTurnId: movedQueuedTurnId, action: "move" });
    try {
      await controller.reorderQueuedTurns(queuedTurnIds);
    } finally {
      setOptimisticQueuedTurns(null);
      setQueuePendingAction(null);
    }
  };

  const cancelQueuedTurn = async (queuedTurnId: string) => {
    if (queuePendingAction || editingQueuedTurn) return;
    setQueuePendingAction({ queuedTurnId, action: "cancel" });
    try {
      await controller.cancelQueuedTurn(queuedTurnId);
    } finally {
      setQueuePendingAction(null);
    }
  };

  const steerQueuedTurn = async (queuedTurnId: string) => {
    if (botIdentityUnknown || queuePendingAction || editingQueuedTurn || !canSteerActiveRun || !activeRun) return;
    const queuedTurn = serverQueuedTurns.find((turn) => turn.id === queuedTurnId);
    if (!queuedTurn) return;
    setQueuePendingAction({ queuedTurnId, action: "steer" });
    try {
      await controller.steerQueuedTurn(queuedTurnId);
    } finally {
      setQueuePendingAction(null);
    }
  };

  const editQueuedTurn = (queuedTurnId: string) => {
    if (botIdentityUnknown || queuePendingAction || composerAction || uploadingAttachments || composerHasInput) return;
    const queuedTurn = queuedTurns.find((turn) => turn.id === queuedTurnId);
    if (!queuedTurn) return;
    setEditingQueuedTurn(queuedTurn);
    setReferenceTokens([]);
    attachments.clear();
    setDraft(queuedTurnEditText(queuedTurn));
  };

  const openNewChatDraft = (draftPatch?: Parameters<typeof prepareNewChatDraft>[0]) => {
    setEditingQueuedTurn(null);
    setOptimisticQueuedTurns(null);
    setSubmissionError(null);
    controller.startNewChat();
    reportedChatId.current = null;
    onActiveChatChanged?.(null);
    botMention.clearNotice();
    prepareNewChatDraft(draftPatch);
    setGlobalView("draft");
    setLocalComposerFocusRequestId((requestId) => requestId + 1);
  };
  const startNewChat = () => openNewChatDraft();
  // Failure recovery continues the failed Chat's project, even when it was opened from global Chat.
  useLayoutEffect(() => {
    recoverInNewChatRef.current = () => openNewChatDraft({ projectId: controller.detail?.record.projectId ?? projectId });
    recoverInForkRef.current = (chatId, title) => selectChat(chatId, title);
  });

  const selectChat = (chatId: string, fallbackTitle?: string) => {
    setEditingQueuedTurn(null);
    setOptimisticQueuedTurns(null);
    setSubmissionError(null);
    controller.selectChat(chatId);
    const selected = controller.items.find((item) => item.chat.id === chatId);
    reportedChatId.current = chatId;
    onActiveChatChanged?.(chatId, selected?.chat.title ?? fallbackTitle);
    setGlobalView("conversation");
  };

  const botMention = useBotDraftNavigation({ client: client.agents, scope: draftScope, revision: draftRevision, chatId: routedComposerChatId, projectId, sourceHasAttachments: attachments.items.length > 0, seed: seedChatDraft, open: selectChat,
    restoreNewDraft: () => { controller.startNewChat(); reportedChatId.current = null; onActiveChatChanged?.(null); setGlobalView("draft"); },
  });
  // Inbox Reply (openTab(chat, { composerFocus: true })): taken once this conversation is the active tab and loaded.
  const replyFocusRequestId = useChatComposerFocusRequest(controller.detail?.record.chat.id,
    active && globalView === "conversation" && controller.status !== "loading");

  const renderComposer =(mentionActions?: readonly ComposerMentionAction[], verification?: MacVerificationDraft) => {
    const canUseCheckout = !directBotId && !activeRun && !editingQueuedTurn && !verification && !matrixAttachments.pending
      && referenceTokens.length === 0 && attachments.items.length === 0
      && !isMacTerminalProbeDraft(draft) && !isChatElectronPreviewDraft(draft);
    const pendingCheckout = pendingChatReply()?.requestedExecutionRoot?.kind === "project";
    return <>
      <QueuedTurnsPanel
        turns={queuedTurns}
        disabled={Boolean(editingQueuedTurn) || composerAction !== null || uploadingAttachments}
        canSteer={!botIdentityUnknown && canSteerActiveRun} canEdit={!botIdentityUnknown}
        pendingAction={queuePendingAction}
        editingQueuedTurnId={editingQueuedTurn?.id ?? null}
        onSteer={(queuedTurnId) => void steerQueuedTurn(queuedTurnId)}
        onEdit={editQueuedTurn}
        onReorder={(queuedTurnIds, movedQueuedTurnId) => void reorderQueuedTurns(queuedTurnIds, movedQueuedTurnId)}
        onCancel={(queuedTurnId) => void cancelQueuedTurn(queuedTurnId)}
      />
      <CanonicalChatIdentityGate unknown={botIdentityUnknown} loading={botBinding.loading || botExecution.loading} retry={() => { botBinding.retry(); botExecution.retry(); }} onAbort={activeRun ? () => void controller.cancelActiveRun() : undefined}><>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        aria-label="Choose files"
        className="sr-only"
        onChange={(event) => {
          attachments.add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />

      <BrowserPermissionReminder/>
      {canUseCheckout && checkoutMatchesHistory && currentCheckout && !currentCheckout.selected ? (
        <div role="alert" className="flex items-center justify-between gap-2 px-2 pb-2 text-sm">
          <span>The previous worktree is unavailable. You can send this reply in the project checkout.</span>
          <Button size="sm" variant="secondary" disabled={uploadingAttachments} onClick={() => {
            setCheckout(current => current === currentCheckout ? { ...currentCheckout, selected: true } : current);
          }}>Use project checkout</Button>
        </div>
      ) : canUseCheckout && (pendingCheckout || (currentCheckout?.selected && checkoutMatchesHistory)) ? (
        <p role="status" className="px-2 pb-2 text-sm">{pendingCheckout
          ? "The pending reply uses the project checkout." : "This reply will use the project checkout."}</p>
      ) : null}
      <SharedChatComposer
        chatId={controller.detail?.record.chat.id ?? null}
        permissionModeRequest={permissionModeRequest}
        modelPickerRequest={modelPickerRequest}
        value={draft}
        onChange={setDraft}
        draftScopeKey={draftScope}
        followUp={matrixAttachments.pending ? undefined : followUp}
        projectSlashScope={projectSlashScope}
        projectSkillSubmitEnabled={selectionAvailable && !uploadingAttachments}
        setupAnswer={projectSetup.active || projectSetup.introductionVisible}
        referenceTokens={referenceTokens}
        onReferenceTokensChange={setReferenceTokens}
        onAgentMention={botMention.select}
        mentionActions={mentionActions}
        onSubmit={(submission) => {
          if (projectSetup.active) {
            void submit(submission);
            return;
          }
          if (!editingQueuedTurn && activeRun && pendingChatReply()) {
            setSubmissionError("Wait for the active run before retrying this message.");
            return;
          }
          return editingQueuedTurn || activeRun ? submitQueueAction(submission) : submit(submission, verification);
        }}
        onAbort={activeRun ? () => void controller.cancelActiveRun() : undefined}
        busy={Boolean(activeRun) || uploadingAttachments} planApprovable={!activeRun && planAwaitingApproval(controller.detail)} planApproveRequest={planReply.approveRequest} chatStarted={Boolean(activeRun || controller.detail?.messages.length)} memorySwitch={memorySwitch} btw={branchingActions.side ? { onBtw: branchingActions.side.onBtw, reply: branchingActions.side.reply } : null}
        submitWhileBusy={Boolean(activeRun)}
        midRun={activeRun && !editingQueuedTurn && !projectSetup.active ? { steerAvailable: !botIdentityUnknown && canSteerActiveRun } : undefined}
        disabled={controller.status === "loading" || uploadingAttachments || projectSetup.introductionVisible}
        canSubmit={projectSetup.active ? Boolean(draft.trim() && projectSetup.canAnswer) : Boolean(selectionAvailable && !uploadingAttachments && !matrixAttachments.pending && composerHasInput)}
        catalog={providerCatalog}
        attachmentsEnabled={attachmentPolicy.enabled && !projectSetup.active && !projectSetup.introductionVisible}
        automaticRouting={botPresentation?.kind === "recipe"}
        botControls={directBotId ? <BotComposerControls key={directBotId} agentId={directBotId} client={client.agents} catalog={providerCatalog} catalogLoading={providerCatalogLoading} onSetup={openChatProviderSettings} onRefreshCatalog={liveCatalog.refresh} zIndex={DESKTOP_Z_INDEX.popover} disabled={uploadingAttachments} refreshKey={botEventRevision} onChanged={() => setBotEventRevision(value => value + 1)}/> : undefined}
        providerCatalogLoading={!directBotId && providerCatalogLoading}
        selection={selection}
        onSelectionChange={onSelectionChange}
        onProviderSetup={(instance, action) => void handleProviderSetup(instance, action)}
        instanceLocked={controller.detail?.record.providerBinding !== undefined}
        resources={resources}
        resourceSearch={resourceSearch}
        onAttach={matrixAttachments.onAttach}
        attachments={(
          <AttachmentPreviewRow
            items={sendHandoff.visibleAttachments}
            selectionError={matrixAttachments.error ?? attachments.selectionError}
            disabled={uploadingAttachments}
            onRemove={attachments.remove}
            onRetry={(localId) => void attachments.retry(localId)}
          />
        )}
        onNewChat={startNewChat}
        focusRequestId={active ? composerFocusRequestId + localComposerFocusRequestId + replyFocusRequestId : 0}
        autoFocus={projectSetup.introduction}
        placeholder={projectSetup.placeholder ?? (editingQueuedTurn
          ? QUEUED_EDIT_PLACEHOLDER
          : globalView === "conversation" ? "Reply to chat…" : "How can I help you today?")}
        ariaLabel={globalView === "conversation" ? "Reply to chat" : "Start a chat"}
        studioBranch={globalView === "draft" && draftProjectId ? projects.find((project) => project.id === draftProjectId || project.slug === draftProjectId)?.defaultBranch : undefined}
        leadingControls={(
          <ConversationContextPicker
            context={context}
            compact={!context}
            disabled={Boolean(activeRun)}
            onSelect={(targetProjectSlug) => {
              const target = projects.find((project) => project.slug === targetProjectSlug);
              const targetProjectId = target?.id ?? targetProjectSlug;
              if (controller.detail) {
                void moveProject(targetProjectId);
                return;
              }
              setDraftProjectId(targetProjectId);
            }}
            onRemove={() => {
              if (controller.detail) {
                void moveProject(null);
                return;
              }
              setDraftProjectId(null);
            }}
          />
        )}
        speech={{
          scopeKey: routedComposerChatId ?? `new:${projectId ?? "global"}`,
          onDraft: (text) => setDraft((current) => {
            const trimmed = current.trimEnd();
            return trimmed.length > 0 ? `${trimmed} ${text}` : text;
          }),
        }}
        layout={workspaceLayout === "narrow" ? "narrow" : "default"}
      />
      {editingQueuedTurn ? <QueuedTurnEditContext turn={editingQueuedTurn} /> : null}
      {botMention.pending ? <p role="status" className="px-3 text-xs">Opening bot Chat…</p> : null}
      {botMention.error ? <p role="alert" className="px-3 text-xs">{botMention.error}</p> : null}
      <ChatMentionControls client={client.agents} resources={permissionResources} permissionMode={selection?.permissionMode ?? "supervised"}
        bot={Boolean(directBotId)} requiresFullAccess={botPresentation?.requiresFullAccess} confirmed={mentionPermission.confirmed} onConfirm={mentionPermission.confirm} />
      </></CanonicalChatIdentityGate>
    </>
  };

  const sharingChatId = controller.detail?.record.chat.id;
  const chatSharingAction = api && !chromeHost && sharingChatId ? <ChatSharingButton key={sharingChatId} api={api}
    chatId={sharingChatId} copyText={copyText}
    chat={{ title: controller.detail?.record.chat.title, projectId: controller.detail?.record.projectId ?? null }} /> : null;

  return (
    <BotModelRecoveryProvider agentId={directBotId} client={client.agents} onSetup={openChatProviderSettings} onRefreshCatalog={liveCatalog.refresh}><div
      ref={workspaceRef}
      className={`relative flex min-h-0 min-w-0 flex-1 overflow-hidden ${workspaceLayout === "narrow" ? "flex-col" : "flex-row"}`}
      data-slot="canonical-chat-workspace"
      data-layout={workspaceLayout}
    >
      {!externalNavigation && (projectId === null ? (
        <CanonicalChatIndex
          onToggleRead={(record) => { void controller.updateReadState(record.chat.id, chatReadAction(record)); }}
          items={controller.items}
          activeChatId={controller.activeChatId}
          query={query}
          status={controller.status}
          error={controller.error}
          onQueryChange={setQuery}
          onSearch={(value) => void controller.search(value)}
          onSelect={selectChat}
          onDelete={(record) => {
            setDeleteError(null);
            setDeleteTarget({ id: record.chat.id, title: record.chat.title });
          }}
          onNewChat={startNewChat}
          layout={workspaceLayout}
        />
      ) : <aside
        aria-label="Project chats"
        data-layout={workspaceLayout}
        className={`flex shrink-0 flex-col p-3 ${workspaceLayout === "narrow" ? "h-[168px] min-h-[120px] w-full border-b" : "w-[260px] border-r"}`}
        style={{ borderColor: "var(--border-subtle)", background: "var(--bg-sunken)" }}
      >
        <div className="flex items-center justify-between gap-2 px-1 pb-3">
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-semibold leading-[20px]" style={{ color: "var(--text-primary)" }}>
              {projectLabel ?? "Project chats"}
            </h2>
            <p className="text-[12px] leading-[16px] tracking-[0.12px]" style={{ color: "var(--text-tertiary)" }}>
              Project
            </p>
          </div>
          <button
            type="button"
            aria-label="New chat"
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[var(--bg-hover)]"
            onClick={startNewChat}
          >
            <Plus size={15} aria-hidden />
          </button>
        </div>
        <form
          className="relative mb-3"
          onSubmit={(event) => {
            event.preventDefault();
            void controller.search(query);
          }}
        >
          <Search size={14} aria-hidden className="absolute left-2.5 top-2.5" style={{ color: "var(--text-tertiary)" }} />
          <input
            value={query}
            aria-label="Search chats"
            placeholder="Search chats"
            className="h-9 w-full rounded-lg border bg-transparent pl-8 pr-2 text-[14px] leading-[20px] outline-none focus:border-[var(--accent)]"
            style={{ borderColor: "var(--border-default)", color: "var(--text-primary)" }}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setQuery(value);
              if (!value) void controller.refresh();
            }}
          />
        </form>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {controller.items.map((record) => (
            <ChatContextMenu key={record.chat.id} chatId={record.chat.id} primaryAction={{ label: isChatUnread(record) ? "Mark as read" : "Mark as unread", onSelect: () => { void controller.updateReadState(record.chat.id, chatReadAction(record)); } }}>
            <button
              type="button"
              aria-label={record.chat.title}
              aria-pressed={record.chat.id === controller.activeChatId}
              className="w-full rounded-lg px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] aria-pressed:bg-[var(--bg-selected)]"
              onClick={() => selectChat(record.chat.id)}
            >
              <span className="block truncate text-[14px] font-medium leading-[20px]" style={{ color: "var(--text-primary)" }}>
                {isChatUnread(record) ? <span aria-label={`Unread ${record.chat.title}`} className="mr-2 inline-block size-2 rounded-full bg-[var(--accent)]" /> : null}
                {record.chat.title}
              </span>
              <span className="block truncate text-[12px] leading-[16px] tracking-[0.12px]" style={{ color: "var(--text-tertiary)" }}>
                {record.chat.lastMessagePreview ?? "No messages yet"}
              </span>
            </button>
            </ChatContextMenu>
          ))}
          {controller.status === "ready" && controller.items.length === 0 ? (
            <p className="px-2 py-3 text-xs" style={{ color: "var(--text-tertiary)" }}>No chats yet.</p>
          ) : null}
        </div>
      </aside>)}
      <SharedChatSurface
        ref={setBotDetailsContainer}
        ariaLabel={projectId ? "Project Chat" : "Global Chat"}
        project={projectId ? { projectId, label: projectLabel ?? projectId } : undefined}
        aria-hidden={inspectorExclusive || undefined}
        inert={inspectorExclusive || undefined}
        hidden={inspectorExclusive}
        className={cn(
          "matrix-bot-chat-layout @container/bot-chat relative min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          inspectorExclusive ? "hidden" : "flex",
        )}
        {...matrixAttachments.paneProps}
      >
        {matrixAttachments.dialog}
        {sharedScopeId || projectedSharedChat ? (
          collaborationApi && actorId ? (
            sharedScopeId ? <DesktopSharedChatPanel api={collaborationApi} actorId={actorId}
              runtimeId={`desktop:${runtimeSlot}`} scopeId={sharedScopeId}
              headerContainer={sharedHeaderContainer} onMetadata={onSharedChatMetadata}
              onSharedChatUnavailable={onSharedChatUnavailable} />
              : <CanonicalSharedChatPanel api={collaborationApi} actorId={actorId}
                runtimeId={`desktop:${runtimeSlot}`} chatId={controller.detail!.record.chat.id}
                projectId={controller.detail!.record.projectId ?? undefined}
                headerContainer={sharedHeaderContainer} onMetadata={onSharedChatMetadata} />
          ) : (
            <div role="alert" className="m-auto max-w-lg rounded-2xl border p-8 text-center">
              Shared Chat is unavailable. Reconnect your Matrix account and try again.
            </div>
          )
        ) : <>
        {botMention.recovery ? <BotDraftRecoveryPanel onReturn={botMention.returnToOriginalDraft}/> : null}
        {submissionError || controller.error ? (
          <div role="alert" className={cn("mx-auto mt-3 w-[calc(100%-2.5rem)] rounded-lg border px-3 py-2 text-sm", CHAT_CONTENT_WIDTH_CLASS)} style={{ borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}>
            {submissionError ?? controller.error}
          </div>
        ) : null}
        {projectSetup.header}
        {controller.detail && globalView === "conversation" ? (
          <>
            {!directBotId ? chatSharingAction : null}
            <BotChatPanel key={controller.detail.record.chat.id} chatId={controller.detail.record.chat.id} visible={live && !inspectorExclusive}
              settingsRunId={setupReview?.settingsRunId} connectionRunId={setupReview?.connectionRunId} onOpenResourceSettings={openAgentResourceSettings}
              subscribeToConnectionChanges={subscribeToAgentConnectionChanges}
              client={client.agents} directBotId={directBotId} detailsContainer={frameDetailsContainer ?? botDetailsContainer} headerContainer={botHeaderContainer}
              headerActions={chatSharingAction}
              onModelChanged={() => setBotEventRevision(value => value + 1)} onSetup={openChatProviderSettings} onRefreshCatalog={liveCatalog.refresh} catalog={providerCatalog} catalogLoading={providerCatalogLoading} refreshKey={botEventRevision}>
            <DesktopChatApprovalScope projectId={controller.detail.record.projectId} driverKind={controller.detail.record.providerBinding?.driverKind}
              chatId={controller.detail.record.chat.id} readApprovalDiff={live && !inspectorExclusive ? client.readApprovalDiff : undefined}>
            <ChatContextMenu chatId={controller.detail.record.chat.id}>
            <div className="contents">
            <DesktopForkProvenance api={api} chatId={controller.detail.record.chat.id} onOpenChat={selectChat} />
            <SourceChatRoutines client={client.agents} chat={controller.detail.record.chat}
              showPlanMode={planReply.showModeNotice}
              browserRetry={browserRetry ? { target: browserRetry, start: retryTurn } : undefined}
              projectSetup={projectSetup.draft ? { note: projectSetup.note, controls: projectSetup.renderControls, messageId: setupMessageId, compactReply: projectSetup.active && Boolean(projectSetup.draft.interview) } : undefined}
              ordinary={!directBotId && !botIdentityUnknown && !explicitSharedRoute && controller.detail.record.chat.id === routedComposerChatId}
              identity={admissionIdentity} events={eventSource} turns={transcript} callbacks={{
              openChat: selectChat,
              browserChatId: controller.detail.record.chat.id,
              browserPermissions: client.browserPermissions,
              openPermissionMode: () => setPermissionModeRequest(value => value + 1),
              ...artifactActions, ...branchingActions(selectChat, copyText), renderMessageMeta,
              renderCredentialMarker: (message, offset, marker, number) => {
                if (message.role !== "assistant" || credentialScopeKey === null) return marker;
                const occurrence = credentialDisclosure.occurrences.find((item) =>
                  item.messageId === message.id && item.offset === offset && item.length === marker.length);
                return <ChatCredentialDisclosure marker={marker} number={number} occurrence={occurrence}
                  value={occurrence && !credentialDisclosure.unavailable.includes(occurrence.id) ? credentialDisclosure.values[occurrence.id] : undefined}
                  loaded={credentialDisclosure.loaded} availabilityFailed={credentialDisclosure.availabilityFailed}
                  onReveal={credentialDisclosure.reveal} onHide={credentialDisclosure.hide} />;
              },
              copyText,
              openImportedAsset: importedAssets.openImportedAsset,
              openAttachment: (rawPath) => {
                const path = normalizeDesktopEditorPath(rawPath);
                if (!path || !fileNavigation || !controller.detail) return false;
                fileNavigation.open({ chatId: controller.detail.record.chat.id, target: { kind: "home", path, label: path.split("/").at(-1) ?? path } });
                return true;
              },
              openWebLink: openChatWebLink,
              openFile: (rawPath, executionRoot) => {
                if (!fileNavigation || !controller.detail) return false;
                const scope = resolveWorkFilesScope(controller.detail, projects);
                const target = resolveChatInspectorTargetForRun(
                  rawPath, scope, executionRoot, projects,
                );
                if (!target) return false;
                fileNavigation.open({ chatId: scope.chatId, target });
                return true;
              },
              ...(api ? { loadImage: loadChatImage } : {}),
              submitInput: controller.submitInput,
              performAction: performTranscriptAction,
              canPerformAction: canPerformTranscriptAction,
              ...supervisedToolCallbacks({ selection: providerSelection, catalog: providerCatalog, directBot: Boolean(directBotId), onSelectionChange, draft, setDraft }),
              ...planReply.callbacks,
            }} />
            </div>
            </ChatContextMenu>
            <div data-chat-composer-area={projectSetup.draft ? undefined : ""}
              className={projectSetup.draft ? PROJECT_SETUP_COMPOSER_CLASS : "mx-auto w-full max-w-[808px] shrink-0 px-6 pb-5"}>
              <ChatWorktreeActions
                key={JSON.stringify([admissionIdentity, controller.detail.record.chat.id])}
                active={nativeChatChecksActive}
                editingQueuedTurn={Boolean(editingQueuedTurn)}
                actorId={actorId}
                detail={controller.detail}
                permissionMode={providerSelectionScopeReady && selectionAvailable ? selection?.permissionMode : undefined}
                onDraft={stageWorktreeDraft}
                onDiscardDraft={discardWorktreeDraft}
              >
                {(mentionActions, verification) => (
                  <>
                    {pendingTool ? (
                      <SupervisedToolApprovalBar
                        label={`Waiting for you · ${pendingTool.bar}`}
                        onReview={() => document.getElementById(`tool-approval-${pendingTool.id}`)?.scrollIntoView({ block: "center" })}
                      />
                    ) : null}
                    <ChatApprovalDock />
                    {renderComposer(mentionActions, verification)}
                  </>
                )}
              </ChatWorktreeActions>
            </div>
            </DesktopChatApprovalScope>
            </BotChatPanel>
          </>
        ) : projectSetup.header ? (
          <CanonicalNewChatContent introduction={projectSetup.introductionContent} projectId={projectId}
            workspaceLayout={workspaceLayout} composer={renderComposer()} onSelect={setDraft} />
        ) : globalView === "conversation" && (controller.activeChatId || initialChatId) ? (
          <div
            role="status"
            aria-label="Loading chat"
            className="flex min-h-0 flex-1 items-center justify-center text-sm"
            style={{ color: "var(--text-tertiary)" }}
          >
            Loading chat…
          </div>
        ) : (
          <CanonicalNewChatContent projectId={projectId} draftProjectName={context?.projectName} onStartWithoutProject={() => setDraftProjectId(null)} showWelcome={projectId === null || globalView === "draft"} workspaceLayout={workspaceLayout} composer={renderComposer()} onSelect={setDraft}
            pending={shownTranscript?.kind === "draft" ? { turns: transcript, copyText } : undefined} />
        )}
        </>}
      </SharedChatSurface>
      {/* Figma 5.12: /btw and Fork side chat dock as a full-height right panel beside the chat surface. */}
      {controller.detail && globalView === "conversation" && !inspectorExclusive ? branchingActions.side?.panel((text) => setDraft(text)) : null}
      {renderInspector ? (controller.detail ? renderInspector(controller.detail) : null) : inspector}
      {projectId === null ? (
        <DeleteConversationDialog
          conversation={deleteTarget}
          deleting={deleting}
          error={deleteError}
          onCancel={() => {
            if (deleting) return;
            setDeleteTarget(null);
            setDeleteError(null);
          }}
          onConfirm={() => {
            if (!deleteTarget || deleting) return;
            setDeleting(true);
            void controller.deleteChat(deleteTarget.id).then((deleted) => {
              if (deleted) {
                removeChatDraft(deleteTarget.id);
                setDeleteTarget(null);
                setDeleteError(null);
              } else {
                setDeleteError("The Chat could not be deleted. Try again.");
              }
            }).finally(() => setDeleting(false));
          }}
        />
      ) : null}
    </div></BotModelRecoveryProvider>
  );
}
