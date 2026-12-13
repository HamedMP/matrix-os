"use client";
import { useWebRecoveryFork } from "./chat/use-web-row-fork";
import { WebChatConversationColumn, type WebChatComposerProps } from "./chat/WebChatConversationColumn";
import { WebStudioContextRow } from "./chat/WebStudioComposerParts";
import { useWebArchiveStudio } from "./chat/use-web-archive-studio";
import { useWebProjectSetup } from "./chat/useWebProjectSetup";
import { useRoutineOrigin, routineApprovalPlacement, routineOriginChatEligible } from "@matrix-os/ui";
import { BrowserPermissionReviewProvider, chatReplyMetaFor, type ChatReplyRun } from "@matrix-os/ui";
import { queuedTurnEditText, queuedTurnStillQueued } from "@matrix-os/ui";
import { shellChatAttachmentPolicy } from "./chat/attachment-policy";
import { useWebChatRailOrder } from "./chat/useWebChatRailOrder";
import { WebChatRailControls } from "./chat/WebChatRailControls";
import { WebChatRailHeader, WEB_CHAT_RAIL_INSET } from "./chat/WebChatRailRows";
import { ChatRailOrderContext, ChatRailOrderItem, ChatImportSourceFilter, filterChatsByImportSource, type ChatImportSourceFilterValue } from "@matrix-os/ui";
import { WebChatLifecycleGroups, webChatLifecycleGroup } from "./chat/WebChatLifecycleGroups";
import { APPROVE_PLAN_TEXT, PLAN_INTERACTION_MODE, ArchivedChatsPage, ChatRailSection, useChatActionRequest, type ChatArchiveClient } from "@matrix-os/ui";
import { WebChatSearchDialog } from "./chat/WebChatSearchDialog";
import { useWebChatHistory, useInlineChatSearch, useWebChatRowShortcuts } from "./chat/useWebChatHistory";
import { WebChatInspector } from "./chat/WebChatInspector";
import { useWebChatInspectorVisibility } from "./chat/useWebChatInspector";
import type { SideChatClient } from "@matrix-os/ui";
import { WebBotAttention, useWebBotDraftNavigation } from "./chat/WebBotNavigation";
import { EmptyState } from "./chat/ChatAppContentViews";
import type { BrowserPermissionClient } from "@matrix-os/ui";
import type { BrowserPermissionChoice } from "@matrix-os/contracts";
import type { ChatAgentDraftRequest, ChatCollaborationView, ProjectChatSlashScope, StartAgentChat } from "@matrix-os/ui";

import { useChatReadState } from "@matrix-os/ui";
import type { CanonicalSubmitChatInputRequest } from "@matrix-os/contracts";

import { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback, useContext, type ReactNode } from "react";
import { WebChatQueuedTurns } from "./chat/WebChatQueuedTurns";
import { WebChatProjectPicker } from "./chat/WebChatProjectPicker";
import { WebChatComposerControls } from "./chat/WebChatComposerControls";
import { useWebPlanReply } from "./chat/web-plan-reply";
import { WebRunOnControl } from "./chat/WebRunOnControl";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { useChatComposerDraft, type PreparedChatSubmission, type WebChatSubmitOptions } from "./chat/useChatComposerDraft";
import { appendSideChatAnswer } from "./chat/useWebChatHistory";
import { useShellConnectionChanges } from "./onboarding-widget/use-shell-connection-changes";
import { BotModelRecoveryProvider, useDirectBotBinding, useBotExecution, BotBindingStatus, BotDraftRecoveryPanel, useBotConversationSummaries, BotChatPanel, BotComposerControls, ChatAgentsRailSection, ChatAgentsWorkspace, ChatAgentsContent, createAgentProviderCatalogSource, useChatAgentsNavigation, useCloseAgentsOnDraftRequest, type ChatAgentClient } from "@matrix-os/ui";
import type { ChatSubmitOptions } from "@/hooks/useChatState";
import { ChatSharing } from "./chat/ChatSharing";
import { OrganizationDrivesNav } from "./chat/OrganizationDrivesNav";
import { WebProjectsNav, type ProjectTitleOverrides } from "./chat/WebProjectsNav";
import { FocusedWebProject } from "./chat/FocusedWebProject";
import { WebProjectHome } from "./chat/WebProjectHome";
import { ChatTicketBar } from "./chat/ChatTicketBar";
import { useProjectHomeView } from "./chat/project-home-view";
import { readWebProjectAgentContext, WebProjectAgentContextNavigation } from "./chat/WebProjectAgentContext";
import { toGatewayProjectFileResource, projectChats, useWebProjects, type WebProject } from "./chat/web-projects";
import { getGatewayUrl } from "@/lib/gateway";
import { SharedWithMeNav } from "./chat/SharedWithMeNav";
import { ShellChatCollaboration } from "./chat/ShellChatCollaboration";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { normalizeChatFileReference, type FileResourceRef, resolveChatMessageLink, supervisedToolApprovalContext } from "@matrix-os/contracts";
import { ChatFilePanel } from "./chat/ChatFilePanel";
import type {
  CanonicalChatApprovalDecision,
  CanonicalChatModelSelection,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderSetupAction,
} from "@matrix-os/contracts";
import { botTranscriptPlacement, BotTranscriptFallback, BotTranscriptLayout } from "./BotTranscriptState";
import { RoutineMessageReadNotice } from "@matrix-os/ui";
import { type ChatMessage, groupMessages } from "@/lib/chat";
import { Button } from "@/components/ui/button";
import { ShellNotificationCard } from "@/components/ShellNotificationCard";
import { useNotificationChatPresence } from "@/components/notifications/NotificationChatPresence";
import { ShellNotificationPortal } from "@/components/ShellNotificationPortal";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  CANONICAL_PROVIDER_SETUP_ERROR,
  executeCanonicalProviderSetupAction,
  openProviderSettings,
} from "@/lib/canonical-provider-setup";
import {
  DEFAULT_HERMES_CHANNELS,
  createChannelConfiguredPrompt,
} from "./chat-app-hermes";
import {
  WebProviderDriverIcon,
  useChatProviderState,
} from "./chat-app-provider-setup";
import { WebChatSessionHeader, useWebChatTabChrome, type WebChatSessionHeaderActions, type WebChatSessionHeaderState } from "./chat/WebChatSessionHeader";
import {
  RenameableConversationRow,
  type RenameableConversation,
} from "./chat/ChatTitleRename";
import { DeleteChatDialog, useDeleteChatDialog } from "./chat/DeleteChatDialog";
import {
  PlusIcon,
  PanelLeftOpenIcon,
  PanelLeftCloseIcon,
  SearchIcon,
  MessageSquareIcon,
  Settings2Icon,
  ChevronDownIcon,
} from "@/lib/hugeicons";

type ConversationMeta = RenameableConversation;
const MAX_REMEMBERED_DELETIONS = 200;

const HERMES_SETUP_STORAGE_KEY = "matrix:hermes-setup";

function readHermesSetup() {
  if (typeof window === "undefined") {
    return { channels: DEFAULT_HERMES_CHANNELS };
  }
  try {
    const raw = window.localStorage.getItem(HERMES_SETUP_STORAGE_KEY);
    if (!raw) return { channels: DEFAULT_HERMES_CHANNELS };
    const parsed = JSON.parse(raw) as { channels?: unknown };
    return {
      channels: Array.isArray(parsed.channels)
        ? parsed.channels.filter((channel): channel is string => typeof channel === "string").slice(0, 8)
        : DEFAULT_HERMES_CHANNELS,
    };
  } catch (err: unknown) {
    console.warn("[chat] Failed to load Hermes setup:", err instanceof Error ? err.message : String(err));
    return { channels: DEFAULT_HERMES_CHANNELS };
  }
}

function writeHermesSetup(channels: string[]) {
  try {
    window.localStorage.setItem(HERMES_SETUP_STORAGE_KEY, JSON.stringify({ channels }));
  } catch (err: unknown) {
    console.warn("[chat] Failed to save Hermes setup:", err instanceof Error ? err.message : String(err));
  }
}

interface ChatAppProps {
  windowControls?: ReactNode;
  collaborationView?: ChatCollaborationView;
  onOpenSharedChat?: (scopeId: string) => void;
  onOpenSharedProject?: (scopeId: string) => void;
  onOpenSharedHome?: () => void;
  onOpenSharedApp?: (target: import("@matrix-os/contracts").CollaborativeAppDirectoryItem) => void;
  filterUnreadOnly?: boolean;
  onUnreadFilterChange?: (value: boolean) => void;
  active?: boolean;
  /** Actual window visibility, independent of keyboard focus. */
  visible?: boolean;
  readState?: import("@matrix-os/contracts").CanonicalChatReadState;
  displayedThroughSeq?: number;
  onUpdateReadState?: (chatId: string, input: import("@matrix-os/contracts").CanonicalUpdateChatReadStateRequest) => Promise<boolean>;
  messages: ChatMessage[];
  sessionId: string | undefined;
  loadedChatId?: string;
  botSetupReview?: import("@matrix-os/ui").BotSetupReview;
  busy: boolean;
  activeRunId?: string;
  onAbortCurrent?: () => void;
  connected: boolean;
  conversations: ConversationMeta[];
  onNewChat: (projectId?: string) => void;
  onSwitchConversation: (id: string) => void;
  activeConversationTitle?: string;
  onRenameConversation?: (id: string, title: string, onSavedVersion?: (version: number) => void) => Promise<boolean>;
  onDeleteConversation?: (id: string) => Promise<boolean>;
  onArchiveConversation?: (id: string) => Promise<{ chatId: string; revision: number } | null>;
  onRestoreConversation?: (id: string, revision: number) => Promise<boolean>;
  archiveClient?: ChatArchiveClient;
  chatRowActions?: import("@/hooks/useChatState").ChatState["chatRowActions"];
  onListArchivedConversations?: (cursor?: string) => Promise<import("@matrix-os/contracts").CanonicalChatListResponse>;
  onArchiveProjectChats?: (projectId: string) => Promise<{ archived: Array<{ chatId: string; revision: number }>; archivedCount: number; skippedCount: number } | null>;
  onRestoreArchivedChats?: (chats: Array<{ chatId: string; revision: number }>) => Promise<readonly string[]>;
  onSubmit: (
    text: string,
    files?: Array<{ name: string; type: string; data: string }>,
    options?: ChatSubmitOptions,
  ) => void | Promise<boolean>;
  agentClient?: ChatAgentClient;
  browserPermissions?: BrowserPermissionClient;
  readApprovalDiff?: import("@matrix-os/client").ReadChatApprovalDiff;
  agentSummaryClient?: ChatAgentClient;
  authorityKey?: string;
  gatewayUrl?: string;
  sideChatClient?: SideChatClient;
  terminalSessionIds?: readonly string[];
  composerIdentity?: object;
  isCurrentAuthority?: () => boolean;
  botEventRevision?: number;
  routineOriginEvents?: import("@matrix-os/ui").CanonicalChatEventConsumer;
  routineOriginChat?: import("@matrix-os/ui/routine-origin").RoutineOriginChat;
  navigationFresh?:boolean;
  navigationTruncated?:boolean;
  chatChangeRevision?:number;
  chatReadStateUpdates?: readonly import("@matrix-os/ui").ChatNavigationRecord[];
  chatRunStatusChange?:import("@/hooks/useChatState").ChatState["chatRunStatusChange"]; planAwaitingApproval?: boolean;
  loadNavigationPage?: (input: import("@matrix-os/contracts").CanonicalChatNavigationPageQuery) => Promise<import("@matrix-os/contracts").CanonicalChatNavigationPageResponse>;
  searchConversations?: (query: string, input?: { lifecycle?: "active" | "archived"; limit?: number; cursor?: string }) => Promise<import("@matrix-os/contracts").CanonicalChatListResponse>;
  navigationUpdatedAt?: number;
  navigationClassifications?:import("@/hooks/useChatState").ChatState["navigationClassifications"];
  queuedTurns?: CanonicalChatQueuedTurn[];
  onCancelQueuedTurn?: (id: string) => Promise<boolean>;
  onSteerQueuedTurn?: (id: string) => Promise<boolean>;
  canSteerQueuedTurns?: boolean;
  /** The chat state saves `editQueuedTurnId` sends as queued-turn edits (canonical Chat); enables the row's Edit. */
  canEditQueuedTurns?: boolean;
  /** The Chat's project, or the project a new Chat will be created in. */
  chatProjectId?: string;
  chatFileScope?: import("@matrix-os/contracts").CanonicalChatFileScope;
  projectSkillRootAvailable?: boolean | "pending";
  /** Puts a new Chat in a project or moves the active one; null removes it. */
  onSetChatProject?: (projectId: string | null) => void;
  providerSelection?: CanonicalChatModelSelection;
  executionControls?: import("@matrix-os/contracts").CanonicalChatExecutionControls;
  boundProviderInstanceId?: string;
  /** Settled replies' runs, for Studio's reply meta row (Figma 34.12). */
  replyRuns?: ReadonlyMap<string, ChatReplyRun>;
  onSubmitInput?: (runId: string, requestId: string, input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">) => Promise<boolean>;
  onSubmitApproval?: (
    runId: string,
    approvalId: string,
    decision: CanonicalChatApprovalDecision,
    browserChoice?: BrowserPermissionChoice,
  ) => Promise<boolean>;
  /** Retries a failed turn; resolves false when the retry was not admitted. */
  onRetryTurn?: (turnId: string) => Promise<boolean>;
  browserRetry?: import("@matrix-os/ui/browser-runs").ChatBrowserRetry;
  composerDraftRequest?: ChatAgentDraftRequest | null;
  onComposerDraftConsumed?: (id: number) => void;
  onProviderSetupAction?: (
    instance: CanonicalProviderInstanceDescriptor,
    action: CanonicalProviderSetupAction,
  ) => void;
  mobile?: boolean;
  /** A Web Studio Chat tab (Figma 3b.2): Studio's sidebar owns navigation, so no rail, and the Studio composer. */
  studioTab?: { computerLabel?: string; /** The Chat's harness for the approval title ("claude wants to …"). */ agent?: string };
}

export function ChatApp(props: ChatAppProps) {
  return <ChatAgentsWorkspace><BrowserPermissionReviewProvider><ChatAppContent {...props} /></BrowserPermissionReviewProvider></ChatAgentsWorkspace>;
}

function ChatAppContent({
  windowControls, collaborationView, onOpenSharedChat, onOpenSharedProject, onOpenSharedHome, onOpenSharedApp,
  filterUnreadOnly, onUnreadFilterChange,
  active = true, visible = true, readState, displayedThroughSeq = 0, onUpdateReadState,
  messages,
  sessionId,
  loadedChatId,
  botSetupReview,
  busy,
  activeRunId,
  onAbortCurrent,
  connected,
  conversations,
  onNewChat: createChat,
  onSwitchConversation: switchConversation,
  activeConversationTitle,
  onRenameConversation,
  onDeleteConversation,
  onArchiveConversation,
  onRestoreConversation,
  archiveClient, chatRowActions,
  onArchiveProjectChats,
  onRestoreArchivedChats,
  onSubmit,
  providerSelection,
  executionControls,
  boundProviderInstanceId,
  replyRuns,
  browserPermissions, readApprovalDiff, agentClient, agentSummaryClient, authorityKey, gatewayUrl, sideChatClient, terminalSessionIds = [], composerIdentity, isCurrentAuthority, botEventRevision,routineOriginEvents,routineOriginChat,navigationTruncated,chatChangeRevision,chatReadStateUpdates,chatRunStatusChange,planAwaitingApproval = false,navigationClassifications,navigationFresh,loadNavigationPage,searchConversations,navigationUpdatedAt, queuedTurns = [], onCancelQueuedTurn, onSteerQueuedTurn, canSteerQueuedTurns = false, canEditQueuedTurns = false, chatProjectId, chatFileScope, projectSkillRootAvailable, onSetChatProject,
  onSubmitApproval,
  onRetryTurn,
  browserRetry,
  onSubmitInput,
  composerDraftRequest,
  onComposerDraftConsumed,
  onProviderSetupAction,
  mobile = false, studioTab,
  // react-doctor-disable-next-line react-doctor/prefer-useReducer -- these useState fields are independent UI concerns with separate update sites and lifecycles, not one related state machine.
}: ChatAppProps) {
  // Explicit computer changes take effect immediately. The fallback is fixed
  // at mount so shared-chat history routes cannot silently retarget the rail.
  const [mountedGatewayUrl] = useState(getGatewayUrl);
  const projectGatewayUrl = gatewayUrl ?? mountedGatewayUrl;
  const webProjects = useWebProjects(projectGatewayUrl, authorityKey ?? projectGatewayUrl);
  // As on Electron Desktop, selecting a project narrows the sidebar to it; a project that disappears ends focus.
  const [projectFocus, setProjectFocus] = useState<{ identity: string; id: string } | null>(null);
  const focusedProject = projectFocus?.identity === webProjects.identity
    ? webProjects.projects.find(project => project.id === projectFocus.id)
    : undefined;
  const projectHome = !mobile && !sessionId && !collaborationView && focusedProject
    && (!onSetChatProject || chatProjectId === focusedProject.id) ? focusedProject : undefined;
  const [projectHomeView, setProjectHomeView, composeInProject] = useProjectHomeView(projectHome?.id);
  // Bumped when the board opens a task's server-created chat, so the focused rail reloads its project chats.
  const [projectChatsRevision, setProjectChatsRevision] = useState(0);
  const [boardDetails, setBoardDetails] = useState<{ projectId: string; taskId: string } | null>(null);
  const agentsNavigation = useChatAgentsNavigation();
  const settingsNavigation = useContext(WebProjectAgentContextNavigation);
  const subscribeToConnectionChanges = useShellConnectionChanges();
  const setupReview = botSetupReview?.chatId === sessionId ? botSetupReview : undefined;
  useCloseAgentsOnDraftRequest(composerDraftRequest?.id);
  const summaryClient = agentSummaryClient ?? agentClient;
  const [localUnreadOnly, setUnreadOnly] = useState(false);
  const unreadOnly = mobile && (filterUnreadOnly ?? localUnreadOnly);
  useEffect(()=> { if (!mobile && filterUnreadOnly) onUnreadFilterChange?.(false); },[mobile,filterUnreadOnly,onUnreadFilterChange]);
  const [newChatSequence, setNewChatSequence] = useState(0);
  const draftIdentity = composerIdentity ?? agentClient;
  const [agentDraftRequest, setAgentDraftRequest] = useState<(ChatAgentDraftRequest & { ownerIdentity: unknown }) | null>(null);
  if (agentDraftRequest && agentDraftRequest.ownerIdentity !== draftIdentity) setAgentDraftRequest(null);
  const composerScope = sessionId ?? `new:${newChatSequence}`;
  const matrixGatewayUrl = collaborationView ? undefined : projectGatewayUrl;
  const composerKey = JSON.stringify([composerScope, authorityKey, matrixGatewayUrl, chatProjectId]);
  const submitScope = useMemo(() => ({ composerScope, draftIdentity, authorityKey, chatProjectId }), [composerScope, draftIdentity, authorityKey, chatProjectId]);
  const liveSubmitScope = useRef<typeof submitScope | null>(null);
  useLayoutEffect(() => {
    liveSubmitScope.current = submitScope;
    return () => { liveSubmitScope.current = null; };
  }, [submitScope]);
  const startNewChat = (projectId?: string) => {
    if (isCurrentAuthority && !isCurrentAuthority()) return;
    botDraftNavigation.clearNotice();
    agentsNavigation?.close();
    setNewChatSequence((sequence) => sequence + 1);
    setAgentDraftRequest(null);
    createChat(projectId);
  };
  // A new project chat shows the composer even when the project's remembered view is Board.
  const startComposingChat = (projectId?: string) => { composeInProject(projectId ?? null); startNewChat(projectId); };
  const onNewChat = () => { setArchivesOpen(false); startComposingChat(mobile ? undefined : focusedProject?.id); };
  const openProjectHome = (project: WebProject) => {
    if (isCurrentAuthority && !isCurrentAuthority()) return;
    setArchivesOpen(false);
    composeInProject(null);
    setProjectFocus({ identity: webProjects.identity, id: project.id });
    if (!mobile && projectHome?.id !== project.id) startNewChat(project.id);
  };
  const onSwitchConversation = (id: string) => { if (isCurrentAuthority && !isCurrentAuthority()) return; botDraftNavigation.clearNotice(); agentsNavigation?.close(); setArchivesOpen(false); switchConversation(id); };
  const archiveStudio = useWebArchiveStudio((id) => onSwitchConversation(id));
  const composer = useChatComposerDraft(composerScope, draftIdentity, composerKey);
  // Queued-row Edit (parity with Electron Desktop): the queued turn being edited in the composer. Edit mode ends by
  // itself once the turn leaves the queue (the run claimed it) or the chat changes; the draft then stays as it is.
  const [editingQueued, setEditingQueued] = useState<CanonicalChatQueuedTurn | null>(null);
  const activeQueuedEdit = editingQueued && queuedTurnStillQueued(editingQueued, sessionId, queuedTurns) ? editingQueued : null;
  const editQueuedTurn = (queuedTurnId: string) => {
    // Electron's rule: only from an empty composer, one edit at a time.
    if (activeQueuedEdit || composer.text.trim() || composer.resources.length || composer.attachments.length) return;
    const turn = queuedTurns.find((candidate) => candidate.id === queuedTurnId);
    if (!turn) return;
    setEditingQueued(turn);
    composer.setDraft({ text: queuedTurnEditText(turn), resources: [] });
  };
  const botDraftNavigation = useWebBotDraftNavigation({client:summaryClient,identityKey:authorityKey ?? projectGatewayUrl,scope:composerScope,sourceChatId:sessionId,newChatSequence,seed:composer.seedChatDraft,open:onSwitchConversation,
    restore:source=>{ agentsNavigation?.close(); if(source.chatId) switchConversation(source.chatId); else {setNewChatSequence(source.sequence);setAgentDraftRequest(null);createChat();} },
  });
  const [sidebarOpen, setSidebarOpen] = useState(!mobile && !studioTab);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchCenter, setSearchCenter] = useState<number>();
  const [searchBounds, setSearchBounds] = useState<{left:number;right:number}>();
  const revealSearch = () => {
    const root = rootRef.current?.getBoundingClientRect();
    const bounds = root?.width ? {left:root.left,right:root.right} : {left:0,right:window.innerWidth};
    setSearchBounds(bounds);
    const main = rootRef.current?.querySelector("main")?.getBoundingClientRect();
    setSearchCenter(main?.width ? (main.left + main.right) / 2 : root?.width ? root.left + (root.width + (sidebarOpen ? 240 : 0)) / 2 : window.innerWidth / 2);
    setSearchOpen(true);
  };
  const agentDraftSequence = useRef(0);
  const startAgentChat: StartAgentChat = (text, resources) => {
    if (isCurrentAuthority && !isCurrentAuthority()) return;
    agentDraftSequence.current += 1;
    setNewChatSequence((sequence) => sequence + 1);
    createChat();
    setAgentDraftRequest({ id: agentDraftSequence.current, text, resources, ownerIdentity: draftIdentity });
    if (mobile) setSidebarOpen(false);
  };
  const activeDraftRequest = !sessionId && agentDraftRequest?.ownerIdentity === draftIdentity ? agentDraftRequest : composerDraftRequest;
  const consumeDraftRequest = (id: number) => {
    if (agentDraftRequest?.id === id) setAgentDraftRequest(null);
    else onComposerDraftConsumed?.(id);
  };
  const activeFileProjectId = chatFileScope ? (chatFileScope.kind === "project" ? chatFileScope.projectId : undefined)
    : chatProjectId ?? conversations.find(chat => chat.id === sessionId)?.canonicalRecord?.projectId;
  const activeFileWorktreeId = chatFileScope?.kind === "project" ? chatFileScope.worktreeId : undefined;
  const fileScopeUnavailable = chatFileScope?.kind === "unavailable";
  const fileScopeKey = JSON.stringify([authorityKey, projectGatewayUrl, sessionId, chatFileScope ?? null, activeFileProjectId]);
  const activeFileProject = webProjects.projects.find(project => project.id === activeFileProjectId || project.slug === activeFileProjectId);
  const [filePreview, setPreviewFile] = useState<{ chatId: string; scopeKey: string; path: string; resource?: FileResourceRef } | null>(null);
  const previewFile = filePreview?.scopeKey === fileScopeKey ? filePreview : null;
  const previewResource = toGatewayProjectFileResource(previewFile?.resource, activeFileProject);
  const { open: inspectorOpen, opened: inspectorOpened, setOpen: setInspectorOpen } = useWebChatInspectorVisibility(
    JSON.stringify([authorityKey, projectGatewayUrl, sessionId]),
  );
  const [rootWidth, setRootWidth] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (typeof ResizeObserver === "undefined") { setRootWidth(root.clientWidth); return; }
    const observer = new ResizeObserver(() => setRootWidth(root.clientWidth));
    observer.observe(root);
    setRootWidth(root.clientWidth);
    return () => observer.disconnect();
  }, []);
  const previewTrigger = useRef<HTMLElement | null>(null);
  const openMessageFile = (path: string, ownerRelative = false) => {
    if (isCurrentAuthority && !isCurrentAuthority()) return false;
    if (fileScopeUnavailable && !ownerRelative) { setInspectorOpen(true); return false; }
    const target = normalizeChatFileReference(path, activeFileProjectId && !ownerRelative ? { root: "project", projectId: activeFileProject?.id ?? activeFileProjectId, worktreeId: activeFileWorktreeId, baseDirectory: "" } : { root: "home", baseDirectory: "" });
    if (!sessionId || !target || target.kind === "artifact") return false;
    previewTrigger.current = document.activeElement as HTMLElement | null;
    setPreviewFile({ chatId: sessionId, scopeKey: fileScopeKey, path: target.path, resource: target });
    setInspectorOpen(true);
    return true;
  };
  const [sourceFilter, setSourceFilter] = useState<ChatImportSourceFilterValue>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [providerSetupError, setProviderSetupError] = useState<string | null>(null);
  const collaborationViewKey = collaborationView ? JSON.stringify(collaborationView) : null;
  const [sharedMetadata, setSharedMetadata] = useState<{
    viewKey: string;
    title: string;
    role: "owner" | "editor" | "viewer";
  } | null>(null);
  const [collaborationHeaderContainer, setCollaborationHeaderContainer] = useState<HTMLDivElement | null>(null);
  const activeSharedMetadata = sharedMetadata?.viewKey === collaborationViewKey ? sharedMetadata : null;
  const handleSharedMetadata = useCallback((metadata: {
    title: string;
    role: "owner" | "editor" | "viewer";
  }) => {
    if (!collaborationViewKey) return;
    setSharedMetadata({ ...metadata, viewKey: collaborationViewKey });
  }, [collaborationViewKey]);
  const [editingChat, setEditingChat] = useState<{ id: string; source: "header" | "rail" } | null>(null);
  const [renamePending, setRenamePending] = useState(false);
  // Remember Chats deleted here so a project's paged copy cannot bring them back.
  const { pageClient, deletedChatIds, setDeletedChatIds, projectArchiveVersion, setProjectArchiveVersion,
    searchRefreshVersion, setSearchRefreshVersion, archivesOpen, setArchivesOpen,
    archiveChat, archiveProject, onRestored, changed: historyChanged, toast: archiveToast } = useWebChatHistory({
    archive: onArchiveConversation, restore: onRestoreConversation, archiveProjectChats: onArchiveProjectChats,
    restoreMany: onRestoreArchivedChats, client: archiveClient, authorityKey,
    active: active && !mobile,
    projectName: id => webProjects.projects.find(project => project.id === id || project.slug === id)?.name,
  });
  const watchingChat = active && !agentsNavigation?.opened && (mobile || !archivesOpen);
  useChatReadState({ chatId: sessionId, state: readState, throughSeq: displayedThroughSeq,
    active: watchingChat, onRead: onUpdateReadState });
  useNotificationChatPresence(loadedChatId === sessionId ? loadedChatId : undefined, watchingChat && visible, Boolean(activeRunId));
  const [renamedTitles, setRenamedTitles] = useState<ProjectTitleOverrides>({});
  const rememberRenamedTitle = (chatId: string, title: string, titleVersion: number) => setRenamedTitles(current =>
    Object.fromEntries([...Object.entries(current).filter(([id]) => id !== chatId), [chatId, { title, titleVersion }]].slice(-100)));
  const deleteChat = useDeleteChatDialog(onDeleteConversation ? async (chatId: string) => {
    const deleted = await onDeleteConversation(chatId);
    if (deleted) setDeletedChatIds(current => [...current.slice(-(MAX_REMEMBERED_DELETIONS - 1)), chatId]);
    return deleted;
  } : undefined);
  const initialHermesSetupRef = useRef<ReturnType<typeof readHermesSetup> | null>(null);
  const getInitialHermesSetup = () => {
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler cannot yet lower the `??=` logical-assignment operator (BuildHIR Todo); this lazy one-time ref cache is a deliberate first-render localStorage read and rewriting it would not change behavior.
    initialHermesSetupRef.current ??= readHermesSetup();
    return initialHermesSetupRef.current;
  };
  // Bumped by approval cards to open the composer's Permission mode picker, as on Electron Desktop.
  const [permissionModeRequest, setPermissionModeRequest] = useState(0);
  const [modelPickerRequest, setModelPickerRequest] = useState(0);
  // react-doctor-disable-next-line react-hooks-js/refs -- lazy initializer performs one bounded localStorage read.
  const [channels] = useState(() => new Set(getInitialHermesSetup().channels));
  const providerState = useChatProviderState(providerSelection, boundProviderInstanceId, { chatId: sessionId, scopeKey: authorityKey, executionControls, projectId: chatProjectId }); const recoveryFork = useWebRecoveryFork(sessionId, onSwitchConversation);
  const agentProviderCatalog = useMemo(() => createAgentProviderCatalogSource({
    catalog: providerState.catalog,
    hasTrustedCatalog: providerState.hasTrustedCatalog,
    loading: providerState.loading,
    refreshError: providerState.unavailable,
    refresh: providerState.refresh,
  }), [providerState.catalog, providerState.hasTrustedCatalog, providerState.loading, providerState.refresh, providerState.unavailable]);
  const botBinding = useDirectBotBinding(collaborationView ? undefined : sessionId, summaryClient);
  const directBotId = botBinding.agentId;
  const [botModelRevision, setBotModelRevision] = useState(0);
  const [botDetailsContainer, setBotDetailsContainer] = useState<HTMLElement | null>(null);
  const botComposerControls = directBotId ? <BotComposerControls key={directBotId} agentId={directBotId} client={agentClient} catalog={providerState.catalog} catalogLoading={providerState.loading} onSetup={openProviderSettings} onRefreshCatalog={providerState.refresh} refreshKey={(botEventRevision ?? 0) + botModelRevision} zIndex={SHELL_Z_INDEX.popover} onChanged={() => setBotModelRevision(value => value + 1)}/> : undefined;
  const botExecution = useBotExecution(directBotId, summaryClient, providerState.catalog, (botEventRevision ?? 0) + botModelRevision);
  const botPresentation = botExecution.presentation;
  const attachmentPolicy = shellChatAttachmentPolicy(providerState.catalog, directBotId ? botExecution.agent?.selection : providerState.selected ? { instanceId: providerState.selected.instanceId, model: providerState.selected.modelId, options: providerState.selected.selectedOptions } : undefined, botPresentation?.kind === "recipe");
  const botIdentityUnknown = botBinding.status === "loading" || botBinding.status === "error" || botExecution.loading || Boolean(botExecution.error);
  const slashInstance = !botIdentityUnknown && !directBotId ? providerState.activeInstance ?? undefined : undefined;
  const slashCatalogLoading = botBinding.loading || providerState.loading;
  const projectSlash: ProjectChatSlashScope | undefined = !mobile && chatProjectId ? {
    projectId: chatProjectId,
    scope: webProjects.identity,
    read: projectSkillRootAvailable === true && !collaborationView && !directBotId && !botIdentityUnknown && isCurrentAuthority
      ? (path, signal) => readWebProjectAgentContext(projectGatewayUrl, path, signal, isCurrentAuthority)
      : null,
  } : undefined;
  const setupProject = focusedProject && (!chatProjectId || chatProjectId === focusedProject.id) ? focusedProject : webProjects.projects.find(project => project.id === chatProjectId);
  const setupSelection = providerState.selectionAvailable && providerState.selected
    ? { instanceId: providerState.selected.instanceId, model: providerState.selected.modelId, options: providerState.selected.selectedOptions }
    : undefined;
  const projectSetup = useWebProjectSetup({ project: setupProject, chatId: sessionId, scope: webProjects.identity,
    gatewayUrl: projectGatewayUrl, eligible: Boolean(visible && !mobile && !collaborationView && !directBotId && setupProject && projectSkillRootAvailable !== false),
    rootPending: projectSkillRootAvailable === "pending", selection: setupSelection, isCurrentAuthority, openChat: onSwitchConversation,
    leaveSetup: setupProject ? () => openProjectHome(setupProject) : undefined, messages });
  const providerReady = !botIdentityUnknown && (directBotId ? Boolean(botPresentation?.available) : Boolean(!providerState.loading && providerState.selectionAvailable));
  // Comfortable ≥44px touch targets on mobile; unchanged on desktop.
  const touchIcon = mobile ? "size-9" : "size-8";
  const grouped = groupMessages(messages);
  const botTranscript = botTranscriptPlacement(grouped);
  const approvalPermissionMode = directBotId ? botPresentation?.permissionMode : providerState.selected?.permissionMode;
  const onApprovalPermissionMode = !directBotId && providerState.selected?.permissionModes.includes("full_access")
    ? providerState.selectPermissionMode
    : undefined;
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- identity is consumed by the writeHermesSetup useEffect dependency array below; keep an explicit useMemo so the persisted-setup effect only re-runs when the channel set actually changes, not on every render.
  const selectedChannels = useMemo(() => Array.from(channels).sort(), [channels]);
  useEffect(() => {
    writeHermesSetup(selectedChannels);
  }, [selectedChannels]);
  const routineOriginEligible = Boolean(agentClient?.bots?.routineOrigin) && !botIdentityUnknown && routineOriginChatEligible({
    chat: routineOriginChat?.id === sessionId ? routineOriginChat : undefined, ordinary: !collaborationView && botBinding.status === "ordinary",
    fresh: navigationFresh === true && (isCurrentAuthority?.() ?? false),
  });
  const routineOriginScope = useMemo(()=>({client:agentClient,authorityKey,sessionId}),[agentClient,authorityKey,sessionId]);
  const routineOrigin = useRoutineOrigin({client:agentClient?.bots?.routineOrigin,chatId:sessionId,eligible:routineOriginEligible,events:routineOriginEvents,identity:routineOriginScope});
  const routineApprovals = routineApprovalPlacement(routineOrigin.view, grouped.map(group => group.type === "tool_group"
    ? { id: group.messages[0]!.id }
    : { id: group.message.id, boundary: group.message.role === "user" || Boolean(group.message.routineReceipt || group.message.scheduledMessage) }));
  const submitWithHermesSetup = (
    text: string,
    files?: Array<{ name: string; type: string; data: string }>,
    mentionOptions?: WebChatSubmitOptions,
  ) => {
    // Attachment reads can finish after this composer has left its Chat or draft.
    if (liveSubmitScope.current !== submitScope || (isCurrentAuthority && !isCurrentAuthority())) {
      return Promise.resolve(false);
    }
    if (projectSetup.active) return projectSetup.answer(text);
    if (projectSetup.introduction) return Promise.resolve(false);
    if (botIdentityUnknown) return Promise.resolve(false);
    if (directBotId && !botPresentation?.available) return Promise.resolve(false);
    const editQueuedTurnId = mentionOptions?.editQueuedTurnId;
    const callbacks = {
      // A saved queued-turn edit ends edit mode, as on Electron Desktop.
      ...(editQueuedTurnId ? { onAccepted: (chatId?: string) => { setEditingQueued(null); mentionOptions?.onAccepted?.(chatId); } }
        : mentionOptions?.onAccepted ? { onAccepted: mentionOptions.onAccepted } : {}),
      ...(mentionOptions?.onShown ? { onShown: mentionOptions.onShown } : {}),
      ...(mentionOptions?.onAdmissionUnconfirmed ? { onAdmissionUnconfirmed: mentionOptions.onAdmissionUnconfirmed } : {}),
    };
    if (mentionOptions?.retrySubmission) {
      return onSubmit(text, files, { ...mentionOptions.retrySubmission, ...callbacks });
    }
    const submit = (submission: PreparedChatSubmission) => {
      mentionOptions?.onPrepared?.(submission);
      return onSubmit(text, files, { ...submission, ...(editQueuedTurnId ? { editQueuedTurnId } : {}), ...callbacks });
    };
    if (directBotId && botPresentation) {
      const resources = botPresentation.kind === "custom"
        ? [...(mentionOptions?.resources ?? []), ...botExecution.consentResources]
        : mentionOptions?.resources;
      return submit({ displayText: text, instanceId: botPresentation.selection.instanceId, model: botPresentation.selection.model,
        interactionMode: botPresentation.interactionMode, permissionMode: botPresentation.kind === "custom" ? mentionOptions?.permissionMode ?? botPresentation.permissionMode : "default", modelOptions: botPresentation.selection.options ?? [],
        ...(resources?.length ? { resources } : {}),
        ...(mentionOptions?.clientRequestId ? { clientRequestId: mentionOptions.clientRequestId } : {}), ...(mentionOptions?.replyToMessageId ? { replyToMessageId: mentionOptions.replyToMessageId } : {}),
      });
    }
    if (!providerState.selected || !providerState.selectionAvailable) return Promise.resolve(false);
    const usesChannels = providerState.selected.driverKind === "hermes";
    const promptText = usesChannels ? createChannelConfiguredPrompt(text, selectedChannels) : text;
    return submit({
      displayText: text,
      ...(promptText === text ? {} : { promptText }),
      instanceId: providerState.selected.instanceId,
      model: providerState.selected.modelId,
      interactionMode: mentionOptions?.interactionMode ?? providerState.selected.interactionMode,
      permissionMode: mentionOptions?.permissionMode ?? providerState.selected.permissionMode,
      ...(mentionOptions?.resources?.length ? { resources: mentionOptions.resources } : {}),
      ...(mentionOptions?.projectSkillProjectId ? { projectSkillProjectId: mentionOptions.projectSkillProjectId } : {}),
      ...(mentionOptions?.clientRequestId ? { clientRequestId: mentionOptions.clientRequestId } : {}), ...(mentionOptions?.replyToMessageId ? { replyToMessageId: mentionOptions.replyToMessageId } : {}),
      ...(mentionOptions?.steerActiveRun ? { steerActiveRun: true } : {}),
      modelOptions: providerState.selected.selectedOptions,
    });
  };

  const botSummaries = useBotConversationSummaries(summaryClient, conversations.map(item => item.id), active, botEventRevision,navigationClassifications);
  const excludedBotChats = new Set([...botSummaries.conversations.map(item => item.chatId), ...botSummaries.unresolvedChatIds]);
  const ordinaryConversations = conversations.filter(item => !excludedBotChats.has(item.id));
  const railOrder = useWebChatRailOrder(ordinaryConversations,agentClient);
  const orderedConversations = mobile ? ordinaryConversations : railOrder.chats;
  const trimmedSearch = searchQuery.trim();
  const { searchKey, serverSearch, loadMoreSearch } = useInlineChatSearch(searchConversations, trimmedSearch,
    JSON.stringify([authorityKey, projectGatewayUrl, searchRefreshVersion]));
  const filteredConversations = !trimmedSearch
    ? orderedConversations
    : orderedConversations.filter((c) =>
        `${c.title ?? ""}\n${c.preview ?? ""}`.toLowerCase().includes(searchQuery.toLowerCase()),
      );

  const sourceConversations = filterChatsByImportSource(filteredConversations, sourceFilter, item => item.canonicalRecord?.importSource);
  const visibleConversations = unreadOnly ? sourceConversations.filter(item => item.readState?.unread) : sourceConversations;
  const listedConversations = visibleConversations;

  const listedChatIds = new Set([...conversations.map(conv => conv.id), ...deletedChatIds]);
  const renderConversationRow = (conv: ConversationMeta & { searchActiveRun?: boolean }, nowMs?: number) => <RenameableConversationRow
    key={conv.id}
    nowMs={nowMs}
    conversation={conv}
    onToggleRead={onUpdateReadState ? () => { void onUpdateReadState(conv.id, conv.readState?.unread
      ? { type: "mark_read", throughSeq: conv.readState.latestIncomingSeq, baseVersion: conv.readState.version }
      : { type: "mark_unread" }); } : undefined}
    active={conv.id === sessionId && (!agentsNavigation?.opened || agentsNavigation.opened.client !== agentClient)}
    mobile={mobile}
    editing={editingChat?.source === "rail" && editingChat.id === conv.id}
    renamePending={renamePending && editingChat?.id === conv.id}
    onSelect={() => onSwitchConversation(conv.id)} onOpenChat={onSwitchConversation}
    onRenameStart={!mobile && onRenameConversation && !renamePending ? () => setEditingChat({ id: conv.id, source: "rail" }) : undefined}
    onRenameCancel={() => setEditingChat(null)}
    onDelete={!mobile && deleteChat.open ? () => deleteChat.open?.({ id: conv.id, title: conv.title || conv.preview || "New chat" }) : undefined}
    onPin={!mobile && chatRowActions ? () => { void chatRowActions.pin(conv.id, !conv.canonicalRecord?.chat.userState?.pinned).then(done => { if (done) historyChanged(); }); } : undefined}
    moveItems={!mobile && chatRowActions ? [{ label: "No project", onSelect: () => { void chatRowActions.move(conv.id, null).then(done => { if (done) historyChanged(); }); } }, ...webProjects.projects.map(project => ({ label: project.name, onSelect: () => { void chatRowActions.move(conv.id, project.id).then(done => { if (done) historyChanged(); }); } }))] : undefined}
    projectName={webProjects.projects.find(project => project.id === conv.canonicalRecord?.projectId || project.slug === conv.canonicalRecord?.projectId)?.name}
    onArchive={!mobile && onArchiveConversation ? () => { void archiveChat(conv); } : undefined}
    onRenameCommit={(title) => {
      if (!onRenameConversation || renamePending) return;
      setRenamePending(true);
      void onRenameConversation(conv.id, title, version => rememberRenamedTitle(conv.id, title, version)).then((saved) => {
        if (saved) { setEditingChat(null); setSearchRefreshVersion(version => version + 1); }
      }).catch((error: unknown) => {
        console.warn("[chat] Rename failed:", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => setRenamePending(false));
    }}
  />;

  // Reorderable within its lifecycle group, in the main list and in a focused project alike.
  const projectRefreshVersion = JSON.stringify([projectArchiveVersion, navigationUpdatedAt, chatChangeRevision, chatRunStatusChange?.revision, sessionId, activeRunId]);
  const renderRailRow = (conv: ConversationMeta) => <ChatRailOrderItem key={conv.id} id={conv.id} kind="chat" group={webChatLifecycleGroup(conv)}>{renderConversationRow(conv)}</ChatRailOrderItem>;

  useWebChatRowShortcuts({ active: active && !mobile && !studioTab && !searchOpen && !archivesOpen, record: conversations.find(conv => conv.id === sessionId),
    archive: onArchiveConversation ? archiveChat : undefined,
    pin: chatRowActions ? conv => { void chatRowActions.pin(conv.id, !conv.canonicalRecord?.chat.userState?.pinned).then(done => { if (done) historyChanged(); }); } : undefined,
    rename: onRenameConversation ? conv => setEditingChat({id:conv.id,source:"rail"}) : undefined,
    read: onUpdateReadState ? conv => { void onUpdateReadState(conv.id, conv.readState?.unread ? {type:"mark_read",throughSeq:conv.readState.latestIncomingSeq,baseVersion:conv.readState.version} : {type:"mark_unread"}); } : undefined,
  });

  const setupAnswer = Boolean(projectSetup.introduction || projectSetup.active);
  const setupView = setupAnswer || Boolean(projectSetup.draft);
  const isEmpty = messages.length === 0 && !busy && !setupView;

  const runProviderSetupAction = async (
    instance: CanonicalProviderInstanceDescriptor,
    action: CanonicalProviderSetupAction,
  ) => {
    setProviderSetupError(null);
    if (onProviderSetupAction) {
      onProviderSetupAction(instance, action);
      return;
    }
    try {
      const completed = await executeCanonicalProviderSetupAction({ instance, action });
      if (!completed) setProviderSetupError(CANONICAL_PROVIDER_SETUP_ERROR);
    } catch (error: unknown) {
      console.warn("[chat] Provider setup dispatch failed:", error instanceof Error ? error.name : typeof error);
      setProviderSetupError(CANONICAL_PROVIDER_SETUP_ERROR);
    }
  };

  // One Plan approve path for the composer's ⌘↵ and Studio's Plan card: Act mode, then the follow-up in Act mode.
  const approvePlan = () => { providerState.selectInteractionMode("default"); void submitWithHermesSetup(APPROVE_PLAN_TEXT, undefined, { interactionMode: "default" }); };
  const composerToolbar = !collaborationView && !botIdentityUnknown && !directBotId
    ? <WebChatComposerControls providerState={providerState} lockedInstanceId={boundProviderInstanceId} permissionModeRequest={permissionModeRequest} modelPickerRequest={modelPickerRequest}
      onSetupAction={(instance, action) => { void runProviderSetupAction(instance, action); }} chatId={sessionId} studio={Boolean(studioTab)} computerLabel={studioTab?.computerLabel} plan={{ canApprove: !busy && planAwaitingApproval, draftEmpty: !composer.text.trim(), onApprove: approvePlan }} />
    : undefined;
  const planReply = useWebPlanReply({ enabled: Boolean(studioTab && composerToolbar) && !busy && planAwaitingApproval, messages, draft: composer.text, approve: approvePlan,
    setDraft: composer.setText, rootRef });
  // Electron Desktop's pane toggle at the top-left of the Chat pane; the phone drawer has its own close button.
  // A Studio tab has no rail: Studio's sidebar holds the Chats and New chat.
  const sidebarToggle = studioTab || (mobile && sidebarOpen) ? null : (
    <Button variant="ghost" size="icon" aria-label={sidebarOpen ? "Close Chat sidebar" : "Open Chat sidebar"} aria-expanded={sidebarOpen}
      className={`${touchIcon} shrink-0 text-muted-foreground hover:text-foreground`} onClick={() => setSidebarOpen(!sidebarOpen)}>
      {sidebarOpen ? <PanelLeftOpenIcon className="size-4" /> : <PanelLeftCloseIcon className="size-4" />}
    </Button>
  );
  const headerNewChat = !sidebarOpen && !studioTab
    ? <Button variant="ghost" size="icon" className={`${touchIcon} text-muted-foreground hover:text-foreground`} onClick={onNewChat} title="New chat"><PlusIcon className="size-4" /></Button>
    : null;
  const projectControl = onSetChatProject && !collaborationView && !directBotId
    ? <WebChatProjectPicker projectId={chatProjectId} projects={webProjects} connected={connected} disabled={Boolean(activeRunId)} onSelect={onSetChatProject} />
    : undefined;
  const queuePanel = <WebChatQueuedTurns key={`queue:${sessionId ?? "new"}`} turns={queuedTurns} canSteer={canSteerQueuedTurns && !activeQueuedEdit}
    onCancel={onCancelQueuedTurn} onSteer={onSteerQueuedTurn} {...(canEditQueuedTurns ? { onEdit: editQueuedTurn } : {})}
    editingQueuedTurnId={activeQueuedEdit?.id ?? null} />;
  const chatProject = webProjects.projects.find(project => project.id === chatProjectId || project.slug === chatProjectId);
  const composerProps: WebChatComposerProps = { leadingControls: studioTab ? undefined : projectControl, toolbarControls: composerToolbar, queue: queuePanel,
    ...(activeQueuedEdit ? { editingQueuedTurnId: activeQueuedEdit.id } : {}), attachmentPolicy: attachmentPolicy.error, matrixGatewayUrl, slashInstance, slashCatalogLoading, projectSlash, isCurrentAuthority, botControls: botComposerControls, botContext: Boolean(directBotId), composer, agentClient, onOpenBotMention: botDraftNavigation.openBotMention, scope: composerScope,
    driveContextEnabled: !directBotId && providerState.selected?.supportsCompanyDriveContext === true, botConsentResources: botExecution.consentResources, botRequiresFullAccess: botPresentation?.requiresFullAccess, permissionMode: directBotId ? botPresentation?.permissionMode ?? "default" : providerState.selected?.permissionMode ?? "supervised",
    ...(studioTab ? { studio: { steerAvailable: canSteerQueuedTurns && Boolean(onSteerQueuedTurn),
      // Inbox Reply focuses the composer only once this chat is the visible tab and its own transcript is mounted.
      ...(watchingChat && visible && sessionId && loadedChatId === sessionId && messages.length > 0 ? { focusChatId: sessionId } : {}), contextRow: <WebStudioContextRow projectControl={projectControl} computerLabel={studioTab.computerLabel} permissionModeRequest={permissionModeRequest}
      computerControl={collaborationView ? undefined : <WebRunOnControl chatStarted={messages.length > 0 || busy} catalog={providerState.catalog} currentLabel={studioTab.computerLabel} />}
      providerState={composerToolbar ? providerState : undefined} /> } } : {}) };
  const sessionHeader: WebChatSessionHeaderState = { mobile, chatId: sessionId, title: activeConversationTitle,
    setup: setupAnswer && (!sessionId || !activeConversationTitle), editing: editingChat?.source === "header" && editingChat.id === sessionId,
    renamePending, canRename: Boolean(onRenameConversation), connected, inspector: Boolean(!mobile && !collaborationView && sessionId && sideChatClient),
    inspectorOpen, sharedView: Boolean(collaborationView), sharedTitle: activeSharedMetadata?.title, sharedRole: activeSharedMetadata?.role,
    projectId: chatProject?.id ?? chatProjectId, projectName: chatProject?.name, computerLabel: studioTab?.computerLabel };
  const sessionHeaderActions: WebChatSessionHeaderActions = {
    startRename: () => { if (sessionId && activeConversationTitle) setEditingChat({ id: sessionId, source: "header" }); },
    cancelRename: () => setEditingChat(null),
    commitRename: (title) => {
      if (!sessionId || !onRenameConversation || renamePending) return;
      setRenamePending(true);
      void onRenameConversation(sessionId, title, version => rememberRenamedTitle(sessionId, title, version)).then((saved) => {
        if (saved) { setEditingChat(null); setSearchRefreshVersion(version => version + 1); }
      }).catch((error: unknown) => {
        console.warn("[chat] Rename failed:", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => setRenamePending(false));
    },
    toggleInspector: () => setInspectorOpen(value => !value),
  };
  // Studio row menu Rename (L10.1) opens this chat and asks its header title editor to start.
  useChatActionRequest(sessionId, "rename", sessionHeaderActions.startRename, Boolean(onRenameConversation && activeConversationTitle && !collaborationView));
  const sessionHeaderHosted = useWebChatTabChrome({ enabled: Boolean(studioTab), state: sessionHeader, actions: sessionHeaderActions,
    collaborationSlot: setCollaborationHeaderContainer, projectName: chatProject?.name ?? focusedProject?.name, computerLabel: studioTab?.computerLabel });

  return (
    <div ref={rootRef} data-chat-notification-host className={`chat-web-design relative flex h-full antialiased ${studioTab ? "" : "bg-background"}`} onClickCapture={(event) => {
      const element = event.target instanceof Element ? event.target : null;
      const anchor = element?.closest("a");
      const code = element?.closest("code");
      const raw = anchor?.getAttribute("href") ?? (code && !code.closest("pre") ? code.textContent : null);
      if (!raw) return;
      const target = resolveChatMessageLink(raw);
      if (target?.kind === "file" && (anchor || /[/.]/.test(raw))) {
        event.preventDefault();
        openMessageFile(raw);
      }
    }}>
      {archiveToast}
      {providerSetupError && (
        <ShellNotificationPortal>
          <ShellNotificationCard
            className="rounded-lg border border-destructive/20 bg-destructive/10 px-4 py-2 text-xs text-destructive shadow-[0_18px_60px_-24px_rgba(239,68,68,0.58),0_24px_60px_-30px_rgba(0,0,0,0.38)] backdrop-blur-md"
            role="alert"
          >
            {providerSetupError}
          </ShellNotificationCard>
        </ShellNotificationPortal>
      )}
      {/* Sidebar */}
      {studioTab ? null : <ChatRailOrderContext.Provider value={{manual:!mobile,move:railOrder.move,chatIds:railOrder.manualIds,scopeKey:railOrder.scopeKey}}><aside data-rail-order-root aria-busy={navigationFresh===false}
        className={`z-20 flex flex-col border-r border-sidebar-border bg-background text-foreground backdrop-blur transition-all duration-200 ease-out ${
          sidebarOpen
            ? mobile ? "absolute inset-y-0 left-0 w-[min(86vw,320px)] shadow-2xl" : "w-[240px]"
            : "w-0 overflow-hidden"
        }`}
      >
        <WebChatRailHeader mobile={mobile} touchIcon={touchIcon} onClose={() => setSidebarOpen(false)} onNewChat={onNewChat} />

        {/* Search remains reachable while the conversation list scrolls. */}
        {!mobile ? <WebChatRailControls active={active} onSearch={revealSearch} scope={rootRef} sourceFilter={sourceFilter} onSourceFilter={setSourceFilter}/> : <div className="px-3 pb-2">
          <div className={`flex items-center gap-2 rounded-lg bg-background/60 px-2.5 text-xs ${mobile ? "py-2.5" : "py-1.5"}`}>
            <SearchIcon className="size-3.5 text-muted-foreground" />
            <input
              type="text"
              aria-label="Search chats"
              placeholder="Search chats..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1 bg-transparent outline-none placeholder:text-muted-foreground/60 text-foreground"
            />
          </div>
        </div>

        }
        {mobile ? <div className="px-3 pb-2"><ChatImportSourceFilter value={sourceFilter} onChange={setSourceFilter}/></div> : null}
        {sourceFilter !== "all" && listedConversations.length === 0 && !webProjects.loading && !webProjects.error
          && webProjects.projects.length === 0 ? <p className="px-3 pb-2 text-xs text-muted-foreground">No chats match this source.</p> : null}
        <ScrollArea className="min-h-0 min-w-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!min-w-0">
        {onOpenSharedHome && !focusedProject ? <SharedWithMeNav active={collaborationView?.kind === "home"} onOpen={() => {
          if (isCurrentAuthority && !isCurrentAuthority()) return;
          setArchivesOpen(false);
          onOpenSharedHome();
          if (mobile) setSidebarOpen(false);
        }} /> : null}
        <div className={`pb-2 ${WEB_CHAT_RAIL_INSET}`} hidden={Boolean(focusedProject)}><ChatAgentsRailSection visible={visible && sidebarOpen} activeChatId={sessionId} activeAgentId={directBotId} menuZIndex={SHELL_Z_INDEX.popover} client={agentClient} summaryClient={summaryClient} isCurrent={isCurrentAuthority} onOpenBotChat={onSwitchConversation} onStartChat={startAgentChat} onOpen={() => { setArchivesOpen(false); if (mobile) setSidebarOpen(false); }} onSetup={openProviderSettings} /></div>
        {mobile ? <div className="flex gap-2 px-3 pb-2 text-xs">
          <Button variant="ghost" size="sm" className="aria-pressed:bg-accent" aria-pressed={!unreadOnly} onClick={() => { setUnreadOnly(false); onUnreadFilterChange?.(false); }}>All</Button>
          <Button variant="ghost" size="sm" className="aria-pressed:bg-accent" aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(true); onUnreadFilterChange?.(true); }}>Unread</Button>
        </div>
        : null}
        {unreadOnly && visibleConversations.length === 0 && !webProjects.loading && !webProjects.error
          && webProjects.projects.length === 0 ? <p className="px-3 text-xs text-muted-foreground">No unread chats.</p> : null}
        {/* Conversation list */}

          <div className="px-2 pb-3">
            {trimmedSearch && searchConversations ? <section aria-label="Chat search results" className="px-2 py-2 text-sm">
              <h2 className="mb-2 text-xs font-medium text-muted-foreground">Search results</h2>
              {serverSearch.key !== searchKey || serverSearch.loading ? <p role="status">Searching chats…</p> : null}
              {serverSearch.key === searchKey && serverSearch.error ? <p role="alert">Search is unavailable. Try again.</p> : null}
              {serverSearch.key === searchKey && !serverSearch.loading && !serverSearch.error ? <>
                {filterChatsByImportSource(serverSearch.rows.filter(row => !deletedChatIds.includes(row.id) && (!focusedProject || row.projectId === focusedProject.id || row.projectId === focusedProject.slug)
                  && (!unreadOnly || row.readState?.unread)), sourceFilter, row => row.importSource)
                  .map(row => <div key={row.id}>{renderConversationRow(row)}</div>)}
                {serverSearch.rows.length === 0 ? <p>No matching chats.</p> : null}
                {serverSearch.nextCursor ? <button type="button" className="mt-2 w-full rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent" disabled={serverSearch.loadingMore} onClick={loadMoreSearch}>
                  {serverSearch.loadingMore ? "Loading…" : "Show more"}
                </button> : null}
                {serverSearch.loadMoreError ? <p role="alert">Could not load more results. Try again.</p> : null}
              </> : null}
            </section> : focusedProject ? <FocusedWebProject key={`${webProjects.identity}/${focusedProject.id}/${unreadOnly}/${projectChatsRevision}`} project={focusedProject} gatewayUrl={projectGatewayUrl} chats={projectChats(visibleConversations, focusedProject)}
              listedChatIds={listedChatIds} scopeKey={railOrder.scopeKey} activeChatId={sessionId} activeChatTitle={activeConversationTitle} renamedTitles={renamedTitles}
              onSelectChat={onSwitchConversation} renderRow={renderRailRow} renderOlderRow={renderConversationRow} onBack={() => setProjectFocus(null)} onOpenHome={mobile ? undefined : () => openProjectHome(focusedProject)} mobile={mobile}
              unreadOnly={unreadOnly} sourceFilter={sourceFilter} searchQuery={searchQuery} onArchiveProject={onArchiveProjectChats ? archiveProject : undefined} loadNavigationPage={loadNavigationPage} refreshVersion={projectRefreshVersion} chatReadStateUpdates={chatReadStateUpdates}/> : <>
            <WebChatLifecycleGroups chatReadStateUpdates={chatReadStateUpdates} conversations={listedConversations} scopeKey={railOrder.scopeKey} navigationUpdatedAt={navigationUpdatedAt} loadPage={loadNavigationPage} excludedChatIds={deletedChatIds} unreadOnly={unreadOnly} sourceFilter={sourceFilter} attentionCount={botSummaries.conversations.filter(bot => bot.pendingApprovalCount > 0).length}
              projects={<><WebProjectsNav key={authorityKey ?? projectGatewayUrl} state={webProjects} gatewayUrl={projectGatewayUrl}
                chats={visibleConversations} listedChatIds={listedChatIds} activeChatId={sessionId} activeChatTitle={activeConversationTitle} renamedTitles={renamedTitles}
                onSelectChat={onSwitchConversation} onFocusProject={openProjectHome} renderChat={renderConversationRow} mobile={mobile} unreadOnly={unreadOnly}
                sourceFilter={sourceFilter} searchQuery={searchQuery} onArchiveProject={onArchiveProjectChats ? archiveProject : undefined} loadNavigationPage={loadNavigationPage} refreshVersion={projectRefreshVersion} chatReadStateUpdates={chatReadStateUpdates}/>
                <OrganizationDrivesNav chats={sourceConversations} client={agentClient} onNewChat={startAgentChat} onSelectChat={onSwitchConversation} activeChatId={sessionId}/></>}
              attention={botSummaries.conversations.some(bot => bot.pendingApprovalCount > 0) ? <WebBotAttention heading={false} conversations={botSummaries.conversations} onOpen={onSwitchConversation}/> : undefined}
              renderRow={renderRailRow}/>
            {!mobile ? <ChatRailSection label="Archived" count={0} expanded={false} active={archivesOpen} disabled={!archiveClient || !connected} onExpandedChange={() => {
              if (isCurrentAuthority && !isCurrentAuthority()) return;
              setSearchOpen(false); agentsNavigation?.close(); setArchivesOpen(true);
            }}>{null}</ChatRailSection> : null}
            {ordinaryConversations.length === 0 && !botSummaries.loading && (
              <div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
                <span className="inline-flex size-9 items-center justify-center rounded-full bg-foreground/5 text-muted-foreground/60">
                  <MessageSquareIcon className="size-4" aria-hidden="true" />
                </span>
                <p className="text-xs text-muted-foreground/60">No conversations yet</p>
              </div>
            )}</>}
          </div>
        </ScrollArea>
        <DeleteChatDialog {...deleteChat.dialog} />
      </aside></ChatRailOrderContext.Provider>}

      {!mobile && searchOpen ? <WebChatSearchDialog key={JSON.stringify([authorityKey, projectGatewayUrl])} client={pageClient} search={searchConversations}
        recent={conversations.flatMap(item => item.canonicalRecord ? [item.canonicalRecord] : [])} projects={webProjects.projects} centerX={searchCenter} bounds={searchBounds}
        onClose={() => setSearchOpen(false)} onSelect={onSwitchConversation} onProject={openProjectHome} onShared={onOpenSharedHome ? () => { if (isCurrentAuthority && !isCurrentAuthority()) return; setArchivesOpen(false); onOpenSharedHome(); } : undefined}
        onOpenArchived={() => setArchivesOpen(true)} onRestored={onRestored}/> : null}
      {!mobile && archivesOpen && archiveClient ? <div className="relative flex min-w-0 flex-1">{windowControls || !sidebarOpen ? <div className="absolute left-3 top-2 z-10 flex items-center">{windowControls}{!sidebarOpen ? sidebarToggle : null}</div> : null}<ArchivedChatsPage key={JSON.stringify([authorityKey, projectGatewayUrl])}
        client={pageClient!} projects={webProjects.projects} onChanged={historyChanged} refreshVersion={projectArchiveVersion} studio={archiveStudio}/></div> : null}
      {/* Main content */}
      <div hidden={archivesOpen && !mobile} className={archivesOpen && !mobile ? "hidden" : "contents"}><BotModelRecoveryProvider agentId={directBotId} client={agentClient} onSetup={openProviderSettings} onRefreshCatalog={providerState.refresh}><ChatAgentsContent onOpenResourceSettings={settingsNavigation ? resource => (resource === "skills" ? settingsNavigation.openSkillsSettings : settingsNavigation.openMcpSettings)?.() : undefined} resourceSettingsOpen={settingsNavigation?.mcpSettingsOpen} client={agentClient} scopeKey={JSON.stringify([authorityKey, sessionId ?? "draft"])} onOpenBotChat={onSwitchConversation}
        providerCatalog={agentProviderCatalog} headerLeading={<>{windowControls}{sidebarToggle}</>}>
      <main ref={setBotDetailsContainer} className="matrix-bot-chat-layout @container/bot-chat relative flex flex-1 flex-col min-w-0" style={{ display: archivesOpen && !mobile ? "none" : undefined }}>
        {/* Top bar; a Studio host shows it in its own subheader instead. */}
        {(!directBotId || collaborationView) && !sessionHeaderHosted ? <WebChatSessionHeader leading={<>{windowControls}{sidebarToggle}{headerNewChat}</>}
          state={sessionHeader} actions={sessionHeaderActions} collaborationSlot={setCollaborationHeaderContainer} /> : null}
        {botIdentityUnknown ? <BotBindingStatus loading={botBinding.loading || botExecution.loading} retry={() => { botBinding.retry(); botExecution.retry(); }}/> : null}

        {collaborationView ? (
          <ShellChatCollaboration view={collaborationView} onOpenChat={onOpenSharedChat} onOpenProject={onOpenSharedProject}
            onOpenApp={onOpenSharedApp} onUnavailable={onOpenSharedHome}
            onSessionMetadata={handleSharedMetadata} headerContainer={collaborationHeaderContainer} />
        ) : <>
        {projectSetup.header}
        <BotChatPanel key={JSON.stringify([authorityKey, sessionId])} chatId={sessionId} client={agentClient} directBotId={directBotId} visible={visible} detailsContainer={botDetailsContainer}
          subscribeToConnectionChanges={subscribeToConnectionChanges}
          settingsRunId={setupReview?.settingsRunId} connectionRunId={setupReview?.connectionRunId}
          onOpenResourceSettings={settingsNavigation?.openMcpSettings}
          headerLeading={<>{windowControls}{sidebarToggle}{headerNewChat}</>}
          headerActions={<>
            {sessionId ? <ChatSharing key={sessionId} chatId={sessionId}
              chat={{ title: activeConversationTitle, projectId: chatProject?.id ?? chatProjectId, projectName: chatProject?.name }} computerName={studioTab?.computerLabel} /> : null}
            {!mobile && sessionId && sideChatClient ? <Button type="button" variant="ghost" size="sm" aria-label="Toggle chat inspector" aria-expanded={inspectorOpen} onClick={() => setInspectorOpen(value => !value)}><PanelLeftCloseIcon className="size-4 rotate-180"/></Button> : null}
            <Button aria-label="Open Agents & providers settings" title="Agents & providers" variant="ghost" size="icon" className="size-8 shrink-0" onClick={() => openProviderSettings()}><Settings2Icon className="size-3.5" aria-hidden="true" /></Button>
            {!connected ? <span className="text-[10px] text-destructive font-medium">Offline</span> : null}
          </>}
          onModelChanged={() => setBotModelRevision(value => value + 1)} catalog={providerState.catalog} catalogLoading={providerState.loading} onSetup={openProviderSettings} onRefreshCatalog={providerState.refresh} refreshKey={(botEventRevision ?? 0) + botModelRevision}>
        {botDraftNavigation.recovery ? <BotDraftRecoveryPanel onReturn={botDraftNavigation.returnToOriginalDraft}/> : null}
        {/* Every task is a chat: a project chat shows its ticket, also before its first message. */}
        {!mobile && chatProjectId && sessionId ? <ChatTicketBar key={`${projectGatewayUrl}/${sessionId}`} gatewayUrl={projectGatewayUrl} chatId={sessionId}
          project={webProjects.projects.find((project) => project.id === chatProjectId)}
          onOpenDetails={(project, task) => { setProjectHomeView("board", project.id); setBoardDetails({ projectId: project.id, taskId: task.id }); openProjectHome(project); }} /> : null}
        {/* Empty state or conversation */}
        <BotTranscriptLayout empty={isEmpty}>{showEmpty=>showEmpty ? (
          <><div className="mx-auto w-full max-w-[720px] px-4"><BotTranscriptFallback placement={botTranscript}/><RoutineMessageReadNotice/></div><EmptyState
            composerProps={composerProps} composerKey={composerKey}
            studioProject={chatProject && !directBotId ? { name: chatProject.name, ...(onSetChatProject ? { onStartWithoutProject: () => onSetChatProject(null) } : {}) } : undefined}
            onSubmit={submitWithHermesSetup}
            connected={connected}
            pending={projectSetup.pending}
            mobile={mobile}
            composerDraftRequest={activeDraftRequest}
            onComposerDraftConsumed={consumeDraftRequest}
            providerReady={providerReady}
            attachmentsEnabled={!botIdentityUnknown && attachmentPolicy.enabled}
            projectHome={projectHome ? <WebProjectHome project={projectHome} identity={webProjects.identity}
              gatewayUrl={projectGatewayUrl} isCurrentAuthority={isCurrentAuthority}
              conversations={projectChats(ordinaryConversations, projectHome)} historyIncomplete={navigationTruncated === true} historyRefreshKey={chatChangeRevision} historyRunStatusChange={chatRunStatusChange} knownChatIds={listedChatIds} botClient={summaryClient}
              onStartSetup={providerState.loading ? undefined : () => { void projectSetup.start(); }}
              setupPending={projectSetup.pending} setupError={projectSetup.error}
              onSelectChat={onSwitchConversation} active={active !== false} view={projectHomeView} onViewChange={setProjectHomeView}
              onProjectChatsChanged={() => setProjectChatsRevision((revision) => revision + 1)}
              detailsTaskId={boardDetails?.projectId === projectHome.id ? boardDetails.taskId : null} /> : undefined}
            projectHomeFullBleed={projectHome !== undefined && projectHomeView === "board"}
          /></>
        ) : (
          <WebChatConversationColumn sessionId={sessionId} messages={messages} grouped={grouped} busy={busy} visible={visible} mobile={mobile}
            connected={connected} activeRunId={activeRunId} onAbortCurrent={onAbortCurrent} composerProps={composerProps} composerKey={composerKey}
            draftRequest={activeDraftRequest} onDraftConsumed={consumeDraftRequest} providerReady={providerReady} providerLoading={providerState.loading}
            catalog={providerState.catalog} attachmentsEnabled={!botIdentityUnknown && attachmentPolicy.enabled} botIdentityUnknown={botIdentityUnknown}
            directBotId={directBotId} projectSetup={projectSetup} setupView={setupView} setupAnswer={setupAnswer} botTranscript={botTranscript}
            routineOrigin={routineOrigin} routineApprovals={routineApprovals} submit={submitWithHermesSetup} onOpenChat={onSwitchConversation}
            openMessageFile={openMessageFile} browserPermissions={browserPermissions} onSubmitInput={onSubmitInput} onSubmitApproval={onSubmitApproval}
            readApprovalDiff={readApprovalDiff}
            onRetryTurn={onRetryTurn} browserRetry={browserRetry} recoveryFork={recoveryFork} onStartNewChat={() => startComposingChat(chatProjectId ?? (mobile ? undefined : focusedProject?.id))}
            onSelectProvider={composerToolbar ? () => setModelPickerRequest((request) => request + 1) : undefined}
            onOpenPermissionMode={() => setPermissionModeRequest(value => value + 1)}
            approvalPermissionMode={approvalPermissionMode} onApprovalPermissionMode={onApprovalPermissionMode}
            approvalContext={studioTab ? supervisedToolApprovalContext(chatProject?.name ?? focusedProject?.name, studioTab.computerLabel) : undefined} approvalAgent={studioTab?.agent} planReply={planReply}
            inPlanMode={Boolean(studioTab && composerToolbar && providerState.selectionAvailable) && providerState.selected?.interactionMode === PLAN_INTERACTION_MODE}
            replyMeta={studioTab ? (messageId) => chatReplyMetaFor(replyRuns?.get(messageId), providerState.catalog) : undefined} />
        )}</BotTranscriptLayout>
        </BotChatPanel>
        </>}
      </main>
      {sessionId && sideChatClient && inspectorOpened && !collaborationView && !mobile ? <div hidden={!inspectorOpen} className={inspectorOpen ? "contents" : "hidden"}><WebChatInspector key={JSON.stringify([authorityKey, projectGatewayUrl, sessionId])}
        active={active && visible && inspectorOpen && !archivesOpen} chatId={sessionId} chatTitle={activeConversationTitle} project={activeFileProject} worktreeId={activeFileWorktreeId}
        projectLoading={Boolean(activeFileProjectId && webProjects.loading)} projectError={fileScopeUnavailable || Boolean(activeFileProjectId && !webProjects.loading && (webProjects.error || !activeFileProject))} onRetryProject={webProjects.retry} gatewayUrl={projectGatewayUrl} layoutKey={authorityKey ? `matrix-chat-inspector:${JSON.stringify([authorityKey, projectGatewayUrl, sessionId])}` : null}
        rootWidth={rootWidth} railWidth={sidebarOpen ? 240 : 0} fileOpenRequest={previewFile ?? undefined} filePath={previewFile?.chatId === sessionId ? previewFile.path : null}
        fileResource={previewFile?.chatId === sessionId ? previewResource : undefined}
        onFilePathChange={path => setPreviewFile(path ? { chatId: sessionId, scopeKey: fileScopeKey, path, resource: activeFileProject ? { kind: "project", projectId: activeFileProject.id, worktreeId: activeFileWorktreeId, path } : { kind: "home", path } } : null)} terminalSessionIds={terminalSessionIds}
        sideChatClient={sideChatClient} onSendToMain={text => { composer.setText(appendSideChatAnswer(composer.text, text)); rootRef.current?.querySelector<HTMLTextAreaElement>("[data-slot=chat-composer] textarea")?.focus(); }}
        onClose={() => { setInspectorOpen(false); setPreviewFile(null); }} /></div> : null}
      {previewFile && previewFile.chatId === sessionId && (mobile || !sideChatClient || collaborationView)
        ? <ChatFilePanel path={previewFile.path} resource={previewResource} gatewayUrl={projectGatewayUrl} onClose={() => setPreviewFile(null)} /> : null}
      </ChatAgentsContent></BotModelRecoveryProvider></div>
    </div>
  );
}
