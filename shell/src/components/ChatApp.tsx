"use client";
import { PROJECT_SETUP_COLUMN_CLASS, PROJECT_SETUP_COMPOSER_CLASS } from "@matrix-os/ui";
import { useWebProjectSetup } from "./chat/useWebProjectSetup";
import { useRoutineOrigin, routineApprovalPlacement, RoutineOriginApprovals, RoutineReceipt, routineOriginChatEligible } from "@matrix-os/ui";
import { BrowserPermissionReviewProvider, BrowserPermissionReminder } from "@matrix-os/ui";
import { shellChatAttachmentPolicy } from "./chat/attachment-policy";
import { useWebChatRailOrder } from "./chat/useWebChatRailOrder";
import { WebChatRailControls } from "./chat/WebChatRailControls";
import { WebChatRailHeader, WEB_CHAT_RAIL_INSET } from "./chat/WebChatRailRows";
import { ChatRailOrderContext, ChatRailOrderItem, ChatImportSourceFilter, filterChatsByImportSource, type ChatImportSourceFilterValue } from "@matrix-os/ui";
import { WebChatLifecycleGroups, webChatLifecycleGroup } from "./chat/WebChatLifecycleGroups";
import { ArchivedChatsPage, ChatRailSection, type ChatArchiveClient } from "@matrix-os/ui";
import { WebChatSearchDialog } from "./chat/WebChatSearchDialog";
import { useWebChatHistory, useInlineChatSearch, useWebChatRowShortcuts } from "./chat/useWebChatHistory";
import { WebChatInspector } from "./chat/WebChatInspector";
import { useWebChatInspectorVisibility } from "./chat/useWebChatInspector";
import type { SideChatClient } from "@matrix-os/ui";
import { WebBotAttention, useWebBotDraftNavigation } from "./chat/WebBotNavigation";
import { EmptyState, AssistantBubble } from "./chat/ChatAppContentViews";
import type { BrowserPermissionClient } from "@matrix-os/ui";
import type { BrowserPermissionChoice } from "@matrix-os/contracts";
import type { ChatAgentDraftRequest, ChatCollaborationView, ProjectChatSlashScope, StartAgentChat } from "@matrix-os/ui";

import { ChatComposerColumn, ChatNewChatContent, useChatReadState, CanonicalChatInputForm, SupervisedToolApprovalBar } from "@matrix-os/ui";
import type { CanonicalChatInputView, CanonicalSubmitChatInputRequest } from "@matrix-os/contracts";
import { supervisedToolApproval, supervisedToolRetryDraft } from "@matrix-os/contracts";

import { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback, useContext, type ReactNode } from "react";
import { WebChatQueuedTurns } from "./chat/WebChatQueuedTurns";
import { WebChatProjectPicker } from "./chat/WebChatProjectPicker";
import { WebChatComposerControls } from "./chat/WebChatComposerControls";
import { CanonicalChatFailureMessage } from "./chat/CanonicalChatFailureMessage";
import { canonicalFailureInput } from "@/lib/canonical-chat-terminal-notices";
import { ChatContextReceipt } from "@matrix-os/ui";
import { ChatRunContextSchema, type CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { ManagedTerminalChatInput } from "./chat/ManagedTerminalChatInput";
import { useChatComposerDraft, type PreparedChatSubmission, type WebChatSubmitOptions } from "./chat/useChatComposerDraft";
import { appendSideChatAnswer } from "./chat/useWebChatHistory";
import { BotModelRecoveryProvider, BotModelFailureNotice, useDirectBotBinding, useBotExecution, BotBindingStatus, BotDraftRecoveryPanel, useBotConversationSummaries, BotChatPanel, BotComposerControls, ChatAgentsRailSection, ChatAgentsWorkspace, ChatAgentsContent, createAgentProviderCatalogSource, useChatAgentsNavigation, useCloseAgentsOnDraftRequest, type ChatAgentClient } from "@matrix-os/ui";
import { BOT_CONNECTION_REQUEST_ACTIVITY_ID, BOT_SETTINGS_PROPOSAL_ACTIVITY_ID } from "@matrix-os/contracts";
import { useShellConnectionChanges } from "./onboarding-widget/use-shell-connection-changes";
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
import { ChatAttachments, ChatContextMenu } from "@matrix-os/ui";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { normalizeChatFileReference, type FileResourceRef, resolveChatMessageLink } from "@matrix-os/contracts";
import { ChatFilePanel, loadChatFile } from "./chat/ChatFilePanel";
import type {
  CanonicalChatApprovalDecision,
  CanonicalChatModelSelection,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderSetupAction,
} from "@matrix-os/contracts";
import { botTranscriptPlacement, BotTranscriptRunState, BotTranscriptFallback, BotTranscriptMessages, BotTranscriptLayout } from "./BotTranscriptState";
import {RoutineOccurrenceMessage, RoutineMessageReadNotice} from "@matrix-os/ui";
import { type ChatMessage, groupMessages } from "@/lib/chat";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
} from "@/components/ai-elements/message";
import { SuggestionChips } from "@/components/ai-elements/suggestions";
import { getMessageSuggestions } from "@/components/ai-elements/suggestions-utils";
import { ToolCallGroup } from "@/components/ToolCallGroup";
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
import {
  CanonicalApprovalMessage,
  canonicalApproval,
} from "./chat/CanonicalApprovalMessage";
import {
  ChatTitleEditor,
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

function loadShellChatImage(src: string) {
  const path = new URL(src, "https://matrix.invalid").searchParams.get("path");
  if (!path) return Promise.reject(new Error("InvalidChatImage"));
  return loadChatFile(path);
}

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
  chatRunStatusChange?:import("@/hooks/useChatState").ChatState["chatRunStatusChange"];
  loadNavigationPage?: (input: import("@matrix-os/contracts").CanonicalChatNavigationPageQuery) => Promise<import("@matrix-os/contracts").CanonicalChatNavigationPageResponse>;
  searchConversations?: (query: string, input?: { lifecycle?: "active" | "archived"; limit?: number; cursor?: string }) => Promise<import("@matrix-os/contracts").CanonicalChatListResponse>;
  navigationUpdatedAt?: number;
  navigationClassifications?:import("@/hooks/useChatState").ChatState["navigationClassifications"];
  queuedTurns?: CanonicalChatQueuedTurn[];
  onCancelQueuedTurn?: (id: string) => Promise<boolean>;
  onSteerQueuedTurn?: (id: string) => Promise<boolean>;
  canSteerQueuedTurns?: boolean;
  /** The Chat's project, or the project a new Chat will be created in. */
  chatProjectId?: string;
  chatFileScope?: import("@matrix-os/contracts").CanonicalChatFileScope;
  terminalControlWorktreeId?: string;
  projectSkillRootAvailable?: boolean | "pending";
  /** Puts a new Chat in a project or moves the active one; null removes it. */
  onSetChatProject?: (projectId: string | null) => void;
  providerSelection?: CanonicalChatModelSelection;
  executionControls?: import("@matrix-os/contracts").CanonicalChatExecutionControls;
  boundProviderInstanceId?: string;
  onSubmitInput?: (runId: string, requestId: string, input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">) => Promise<boolean>;
  onSubmitApproval?: (
    runId: string,
    approvalId: string,
    decision: CanonicalChatApprovalDecision,
    browserChoice?: BrowserPermissionChoice,
  ) => Promise<boolean>;
  /** Retries a failed turn; resolves false when the retry was not admitted. */
  onRetryTurn?: (turnId: string) => Promise<boolean>;
  composerDraftRequest?: ChatAgentDraftRequest | null;
  onComposerDraftConsumed?: (id: number) => void;
  onProviderSetupAction?: (
    instance: CanonicalProviderInstanceDescriptor,
    action: CanonicalProviderSetupAction,
  ) => void;
  mobile?: boolean;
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
  browserPermissions, agentClient, agentSummaryClient, authorityKey, gatewayUrl, sideChatClient, terminalSessionIds = [], composerIdentity, isCurrentAuthority, botEventRevision,routineOriginEvents,routineOriginChat,navigationTruncated,chatChangeRevision,chatReadStateUpdates,chatRunStatusChange,navigationClassifications,navigationFresh,loadNavigationPage,searchConversations,navigationUpdatedAt, queuedTurns = [], onCancelQueuedTurn, onSteerQueuedTurn, canSteerQueuedTurns = false, chatProjectId, chatFileScope, terminalControlWorktreeId, projectSkillRootAvailable, onSetChatProject,
  onSubmitApproval,
  onRetryTurn,
  onSubmitInput,
  composerDraftRequest,
  onComposerDraftConsumed,
  onProviderSetupAction,
  mobile = false,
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
  const subscribeToConnectionChanges = useShellConnectionChanges();
  const settingsNavigation = useContext(WebProjectAgentContextNavigation);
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
  const composer = useChatComposerDraft(composerScope, draftIdentity, composerKey);
  const botDraftNavigation = useWebBotDraftNavigation({client:summaryClient,identityKey:authorityKey ?? projectGatewayUrl,scope:composerScope,sourceChatId:sessionId,newChatSequence,seed:composer.seedChatDraft,open:onSwitchConversation,
    restore:source=>{ agentsNavigation?.close(); if(source.chatId) switchConversation(source.chatId); else {setNewChatSequence(source.sequence);setAgentDraftRequest(null);createChat();} },
  });
  const [sidebarOpen, setSidebarOpen] = useState(!mobile);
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
  const [submittingApprovalId, setSubmittingApprovalId] = useState<string | null>(null);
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
  const providerState = useChatProviderState(providerSelection, boundProviderInstanceId, { chatId: sessionId, scopeKey: authorityKey, executionControls });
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
  const terminalDiscoveryChat = sessionId && !collaborationView
    && botBinding.status === "ordinary" && !botIdentityUnknown && routineOriginChat?.id === sessionId
    && routineOriginChat.ownerScope.type === "personal" && routineOriginChat.lifecycle === "active"
    && providerState.selectionAvailable && providerState.selected?.driverKind === "codex"
    && providerState.selected.interactionMode === "default";
  const managedTerminalScope = terminalDiscoveryChat && activeFileProjectId && terminalControlWorktreeId
    && providerState.selected?.permissionMode === "full_access"
    ? { chatId: sessionId, projectId: activeFileProjectId, worktreeId: terminalControlWorktreeId } : undefined;
  const terminalDiscovery = terminalDiscoveryChat
    ? messages.findLast(message => message.role !== "system")?.terminalDiscovery : undefined;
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
  const waitingTool = grouped.flatMap((group) => {
    if (group.type !== "message") return [];
    const approval = canonicalApproval(group.message);
    if (!approval || approval.browserApproval) return [];
    const view = supervisedToolApproval(approval);
    return view?.kind === "waiting" ? [{ id: approval.approvalId, bar: view.bar }] : [];
  })[0] ?? null;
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
    const callbacks = {
      ...(mentionOptions?.onAccepted ? { onAccepted: mentionOptions.onAccepted } : {}),
      ...(mentionOptions?.onShown ? { onShown: mentionOptions.onShown } : {}),
      ...(mentionOptions?.onAdmissionUnconfirmed ? { onAdmissionUnconfirmed: mentionOptions.onAdmissionUnconfirmed } : {}),
    };
    if (mentionOptions?.retrySubmission) {
      if (mentionOptions.retrySubmission.managedTerminalControl) return Promise.resolve(false);
      return onSubmit(text, files, { ...mentionOptions.retrySubmission, ...callbacks });
    }
    const submit = (submission: PreparedChatSubmission) => {
      mentionOptions?.onPrepared?.(submission);
      return onSubmit(text, files, { ...submission, ...callbacks });
    };
    if (directBotId && botPresentation) {
      const resources = botPresentation.kind === "custom"
        ? [...(mentionOptions?.resources ?? []), ...botExecution.consentResources]
        : mentionOptions?.resources;
      return submit({ displayText: text, instanceId: botPresentation.selection.instanceId, model: botPresentation.selection.model,
        interactionMode: botPresentation.interactionMode, permissionMode: botPresentation.kind === "custom" ? mentionOptions?.permissionMode ?? botPresentation.permissionMode : "default", modelOptions: botPresentation.selection.options ?? [],
        ...(resources?.length ? { resources } : {}),
        ...(mentionOptions?.clientRequestId ? { clientRequestId: mentionOptions.clientRequestId } : {}),
      });
    }
    if (!providerState.selected || !providerState.selectionAvailable) return Promise.resolve(false);
    const managed = mentionOptions?.managedTerminalControl;
    if (managed && (!managedTerminalScope || managed.chatId !== managedTerminalScope.chatId || managed.projectId !== managedTerminalScope.projectId
      || managed.worktreeId !== managedTerminalScope.worktreeId)) return Promise.resolve(false);
    const usesChannels = providerState.selected.driverKind === "hermes";
    const promptText = usesChannels ? createChannelConfiguredPrompt(text, selectedChannels) : text;
    return submit({
      displayText: text,
      ...(promptText === text ? {} : { promptText }),
      instanceId: providerState.selected.instanceId,
      model: providerState.selected.modelId,
      interactionMode: providerState.selected.interactionMode,
      permissionMode: mentionOptions?.permissionMode ?? providerState.selected.permissionMode,
      ...(mentionOptions?.resources?.length ? { resources: mentionOptions.resources } : {}),
      ...(mentionOptions?.projectSkillProjectId ? { projectSkillProjectId: mentionOptions.projectSkillProjectId } : {}),
      ...(managed ? { managedTerminalControl: managed } : {}),
      ...(mentionOptions?.clientRequestId ? { clientRequestId: mentionOptions.clientRequestId } : {}),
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
    onSelect={() => onSwitchConversation(conv.id)}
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

  useWebChatRowShortcuts({ active: active && !mobile && !searchOpen && !archivesOpen, record: conversations.find(conv => conv.id === sessionId),
    archive: onArchiveConversation ? archiveChat : undefined,
    pin: chatRowActions ? conv => { void chatRowActions.pin(conv.id, !conv.canonicalRecord?.chat.userState?.pinned).then(done => { if (done) historyChanged(); }); } : undefined,
    rename: onRenameConversation ? conv => setEditingChat({id:conv.id,source:"rail"}) : undefined,
    read: onUpdateReadState ? conv => { void onUpdateReadState(conv.id, conv.readState?.unread ? {type:"mark_read",throughSeq:conv.readState.latestIncomingSeq,baseVersion:conv.readState.version} : {type:"mark_unread"}); } : undefined,
  });
  const suggestions = getMessageSuggestions(messages);
  const latestReply = messages.findLast(message => !message.tool && (message.role === "user" || message.role === "assistant"));
  const followUp = latestReply?.role === "assistant" && latestReply.suggestedFollowUp
    ? { messageId: latestReply.id, text: latestReply.suggestedFollowUp } : undefined;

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

  const composerToolbar = !collaborationView && !botIdentityUnknown && !directBotId
    ? <WebChatComposerControls providerState={providerState} lockedInstanceId={boundProviderInstanceId} permissionModeRequest={permissionModeRequest} modelPickerRequest={modelPickerRequest}
      onSetupAction={(instance, action) => { void runProviderSetupAction(instance, action); }} />
    : undefined;
  // Electron Desktop's pane toggle at the top-left of the Chat pane; the phone drawer has its own close button.
  const sidebarToggle = mobile && sidebarOpen ? null : (
    <Button variant="ghost" size="icon" aria-label={sidebarOpen ? "Close Chat sidebar" : "Open Chat sidebar"} aria-expanded={sidebarOpen}
      className={`${touchIcon} shrink-0 text-muted-foreground hover:text-foreground`} onClick={() => setSidebarOpen(!sidebarOpen)}>
      {sidebarOpen ? <PanelLeftOpenIcon className="size-4" /> : <PanelLeftCloseIcon className="size-4" />}
    </Button>
  );
  const projectControl = onSetChatProject && !collaborationView && !directBotId
    ? <WebChatProjectPicker projectId={chatProjectId} projects={webProjects} connected={connected} disabled={Boolean(activeRunId)} onSelect={onSetChatProject} />
    : undefined;
  const queuePanel = <WebChatQueuedTurns key={`queue:${sessionId ?? "new"}`} turns={queuedTurns} canSteer={canSteerQueuedTurns}
    onCancel={onCancelQueuedTurn} onSteer={onSteerQueuedTurn} />;

  return (
    <div ref={rootRef} data-chat-notification-host className="chat-web-design relative flex h-full bg-background antialiased" onClickCapture={(event) => {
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
      <ChatRailOrderContext.Provider value={{manual:!mobile,move:railOrder.move,chatIds:railOrder.manualIds,scopeKey:railOrder.scopeKey}}><aside data-rail-order-root aria-busy={navigationFresh===false}
        className={`z-20 flex flex-col border-r border-sidebar-border bg-background text-foreground backdrop-blur transition-all duration-200 ease-out ${
          sidebarOpen
            ? mobile ? "absolute inset-y-0 left-0 w-[min(86vw,320px)] shadow-2xl" : "w-[240px]"
            : "w-0 overflow-hidden"
        }`}
      >
        <WebChatRailHeader mobile={mobile} touchIcon={touchIcon} onClose={() => setSidebarOpen(false)} onNewChat={onNewChat} />

        {/* Search remains reachable while the conversation list scrolls. */}
        {!mobile ? <WebChatRailControls active={active} onSearch={revealSearch} sourceFilter={sourceFilter} onSourceFilter={setSourceFilter}/> : <div className="px-3 pb-2">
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
      </aside></ChatRailOrderContext.Provider>

      {!mobile && searchOpen ? <WebChatSearchDialog key={JSON.stringify([authorityKey, projectGatewayUrl])} client={pageClient} search={searchConversations}
        recent={conversations.flatMap(item => item.canonicalRecord ? [item.canonicalRecord] : [])} projects={webProjects.projects} centerX={searchCenter} bounds={searchBounds}
        onClose={() => setSearchOpen(false)} onSelect={onSwitchConversation} onProject={openProjectHome} onShared={onOpenSharedHome ? () => { if (isCurrentAuthority && !isCurrentAuthority()) return; setArchivesOpen(false); onOpenSharedHome(); } : undefined}
        onOpenArchived={() => setArchivesOpen(true)} onRestored={onRestored}/> : null}
      {!mobile && archivesOpen && archiveClient ? <div className="relative flex min-w-0 flex-1">{windowControls || !sidebarOpen ? <div className="absolute left-3 top-2 z-10 flex items-center">{windowControls}{!sidebarOpen ? sidebarToggle : null}</div> : null}<ArchivedChatsPage key={JSON.stringify([authorityKey, projectGatewayUrl])}
        client={pageClient!} projects={webProjects.projects} onChanged={historyChanged} refreshVersion={projectArchiveVersion}/></div> : null}
      {/* Main content */}
      <div hidden={archivesOpen && !mobile} className={archivesOpen && !mobile ? "hidden" : "contents"}><BotModelRecoveryProvider agentId={directBotId} client={agentClient} onSetup={openProviderSettings} onRefreshCatalog={providerState.refresh}><ChatAgentsContent onOpenResourceSettings={settingsNavigation ? resource => (resource === "skills" ? settingsNavigation.openSkillsSettings : settingsNavigation.openMcpSettings)?.() : undefined} resourceSettingsOpen={settingsNavigation?.mcpSettingsOpen} client={agentClient} scopeKey={JSON.stringify([authorityKey, sessionId ?? "draft"])} onOpenBotChat={onSwitchConversation}
        providerCatalog={agentProviderCatalog} headerLeading={<>{windowControls}{sidebarToggle}</>}>
      <main ref={setBotDetailsContainer} className="matrix-bot-chat-layout @container/bot-chat relative flex flex-1 flex-col min-w-0" style={{ display: archivesOpen && !mobile ? "none" : undefined }}>
        {/* Top bar */}
        {(!directBotId || collaborationView) ? <header data-slot="chat-session-header" className={`flex items-center gap-2 px-3 ${mobile ? "surface-glass min-h-14 border-b" : "min-h-12"}`}>
          {windowControls}{sidebarToggle}
          {!sidebarOpen && (
            <>
              <Button
                variant="ghost"
                size="icon"
                className={`${touchIcon} text-muted-foreground hover:text-foreground`}
                onClick={onNewChat}
                title="New chat"
              >
                <PlusIcon className="size-4" />
              </Button>
            </>
          )}
          {/* Electron Desktop's pane title: the Chat name on the left; the model lives in the composer. */}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center">
              <div className="min-w-0 flex-1 text-left text-[15px] font-medium text-foreground">
                {collaborationView ? (
                  <span className="block truncate px-1.5">
                    {activeSharedMetadata?.title ?? "Chat"}
                  </span>
                ) : setupAnswer && (!sessionId || !activeConversationTitle) ? (
                  <span className="block truncate px-1.5">Project setup</span>
                ) : editingChat?.source === "header" && editingChat.id === sessionId && activeConversationTitle ? (
                  <ChatTitleEditor
                    title={activeConversationTitle}
                    pending={renamePending}
                    onCancel={() => setEditingChat(null)}
                    onCommit={(title) => {
                      if (!sessionId || !onRenameConversation || renamePending) return;
                      setRenamePending(true);
                      void onRenameConversation(sessionId, title, version => rememberRenamedTitle(sessionId, title, version)).then((saved) => {
                        if (saved) { setEditingChat(null); setSearchRefreshVersion(version => version + 1); }
                      }).catch((error: unknown) => {
                        console.warn("[chat] Rename failed:", error instanceof Error ? error.name : "UnknownError");
                      }).finally(() => setRenamePending(false));
                    }}
                  />
                ) : sessionId && activeConversationTitle ? (
                  <button
                    type="button"
                    aria-label={`Rename ${activeConversationTitle}`}
                    title={activeConversationTitle}
                    disabled={!onRenameConversation || renamePending}
                    className={`max-w-full truncate rounded px-1.5 py-0.5 text-left text-[15px] font-medium text-foreground outline-none enabled:hover:bg-[var(--bg-hover)] enabled:focus-visible:ring-2 enabled:focus-visible:ring-primary/40 ${mobile ? "min-h-11 py-2" : ""}`}
                    onClick={() => sessionId && activeConversationTitle && setEditingChat({ id: sessionId, source: "header" })}
                  >
                    {activeConversationTitle}
                  </button>
                ) : null}
                {collaborationView ? (
                  <p className="truncate px-1.5 text-[10px] leading-3 text-muted-foreground">
                    {activeSharedMetadata ? `Shared · ${activeSharedMetadata.role}` : "Shared session"}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
          {!collaborationView && sessionId ? <ChatSharing key={sessionId} chatId={sessionId} /> : null}
          {!mobile && !collaborationView && sessionId && sideChatClient ? <Button type="button" variant="ghost" size="sm" aria-label="Toggle chat inspector" aria-expanded={inspectorOpen} onClick={() => setInspectorOpen(value => !value)}><PanelLeftCloseIcon className="size-4 rotate-180"/></Button> : null}
          {collaborationView ? <div ref={setCollaborationHeaderContainer} className="flex shrink-0 items-center" /> : null}
          {!connected && (
            <span className="text-[10px] text-destructive font-medium">Offline</span>
          )}
        </header> : null}
        {botIdentityUnknown ? <BotBindingStatus loading={botBinding.loading || botExecution.loading} retry={() => { botBinding.retry(); botExecution.retry(); }}/> : null}

        {collaborationView ? (
          <ShellChatCollaboration view={collaborationView} onOpenChat={onOpenSharedChat} onOpenProject={onOpenSharedProject}
            onOpenApp={onOpenSharedApp}
            onSessionMetadata={handleSharedMetadata} headerContainer={collaborationHeaderContainer} />
        ) : <>
        {projectSetup.header}
        <BotChatPanel onOpenResourceSettings={settingsNavigation?.openAgentResourceSettings} subscribeToConnectionChanges={subscribeToConnectionChanges}
          connectionRunId={messages.findLast(item => item.toolDisplay?.id === BOT_CONNECTION_REQUEST_ACTIVITY_ID && item.toolDisplay.state === "completed")?.requestId}
          settingsRunId={messages.findLast(item => item.toolDisplay?.id === BOT_SETTINGS_PROPOSAL_ACTIVITY_ID && item.toolDisplay.state === "completed")?.requestId} key={JSON.stringify([authorityKey, sessionId])} chatId={sessionId} client={agentClient} directBotId={directBotId} visible={visible} detailsContainer={botDetailsContainer}
          headerLeading={<>
            {windowControls}{sidebarToggle}
            {!sidebarOpen ? <Button variant="ghost" size="icon" className={`${touchIcon} text-muted-foreground hover:text-foreground`} onClick={onNewChat} title="New chat"><PlusIcon className="size-4" /></Button> : null}
          </>}
          headerActions={<>
            {sessionId ? <ChatSharing key={sessionId} chatId={sessionId} /> : null}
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
            composerProps={{ leadingControls: projectControl, toolbarControls: composerToolbar, queue: queuePanel, attachmentPolicy: attachmentPolicy.error, matrixGatewayUrl, slashInstance, slashCatalogLoading, projectSlash, isCurrentAuthority, botControls: botComposerControls, botContext: Boolean(directBotId), composer, agentClient, onOpenBotMention: botDraftNavigation.openBotMention, scope: composerScope, driveContextEnabled: !directBotId && providerState.selected?.supportsCompanyDriveContext === true, botConsentResources: botExecution.consentResources, botRequiresFullAccess: botPresentation?.requiresFullAccess, permissionMode: directBotId ? botPresentation?.permissionMode ?? "default" : providerState.selected?.permissionMode ?? "supervised" }}
            composerKey={composerKey}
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
          <div className="flex flex-1 flex-col min-h-0">
            <ChatContextMenu chatId={sessionId} zIndex={SHELL_Z_INDEX.popover}>
            <div className="contents">
            <Conversation className={setupView ? "min-h-0" : undefined}>
              <ConversationContent className={setupView
                ? `${PROJECT_SETUP_COLUMN_CLASS} justify-start gap-4 py-4`
                : "min-h-full justify-end gap-5 px-4 py-5 md:px-0 mx-auto w-full max-w-[720px]"}>
                <RoutineOriginApprovals state={routineOrigin} items={routineApprovals.earlier} notices={false} earlier />
                <BotTranscriptMessages groups={grouped}>{(group, groupIndex, scheduled) => {
                  const id = group.type === "tool_group" ? group.messages[0]!.id : group.message.id;
                  const inlineApprovals = routineApprovals.after.get(id);
                  const review = inlineApprovals ? <div className="mt-5"><RoutineOriginApprovals state={routineOrigin} items={inlineApprovals} notices={false}/></div> : null;
                  if (group.type === "tool_group") {
                    return <div key={`tg-${id}`}><ToolCallGroup tools={group.messages} /><BotTranscriptRunState placement={botTranscript} index={groupIndex}/>{review}</div>;
                  }
                  const msg = group.message;
                  const anchoredContent = <>
                    <ChatContextReceipt context={ChatRunContextSchema.safeParse(msg.metadata?.chatRunContext).data} />
                    <BotTranscriptRunState placement={botTranscript} index={groupIndex}/>
                    {review}
                  </>;
                  if (msg.scheduledMessage) return anchoredContent;
                  if (scheduled && scheduled.fire.attempts > 0) return <>
                    {scheduled.fire.status === "completed" ? null : <RoutineOccurrenceMessage occurrence={scheduled}/>}
                    {anchoredContent}
                  </>;
                  const setupControls = msg.id === projectSetup.messageId ? projectSetup.controls : null;
                  const setupReply = setupControls && projectSetup.active && projectSetup.draft?.interview && msg.role === "assistant";
                  return (
                    <div key={msg.id}>
                      {msg.id === projectSetup.messageId ? projectSetup.note : null}
                      {msg.routineReceipt ? <RoutineReceipt sourceChatId={sessionId} receipt={msg.routineReceipt} text={msg.content} onOpenChat={onSwitchConversation}/> : msg.role === "user" ? (
                        <Message from="user">
                          {msg.attachments?.length ? <ChatAttachments attachments={msg.attachments} open={path => openMessageFile(path, true)} loadImage={loadShellChatImage} /> : null}
                          {msg.content.trim() ? <MessageContent className="group-[.is-user]:rounded-2xl leading-relaxed">
                            <span className="whitespace-pre-wrap break-words">{msg.content}</span>
                          </MessageContent> : null}
                        </Message>
                      ) : msg.metadata?.canonicalInput ? (
                        <CanonicalChatInputForm
                          key={`${sessionId}:${msg.id}`}
                          request={msg.metadata.canonicalInput as CanonicalChatInputView}
                          onSubmit={async (input) => {
                            const request = msg.metadata!.canonicalInput as CanonicalChatInputView;
                            return onSubmitInput ? onSubmitInput(request.runId, request.requestId, input) : false;
                          }}
                        />
                      ) : directBotId && msg.role === "system" && msg.metadata?.canonicalFailureCode === "model_unavailable" ? <BotModelFailureNotice/> : msg.role === "system" && canonicalFailureInput(msg) ? (
                        <CanonicalChatFailureMessage failure={canonicalFailureInput(msg)!} catalog={providerState.catalog} handlers={{
                          retry: onRetryTurn ? async (turnId) => { if (!await onRetryTurn(turnId)) throw new Error("RetryUnavailable"); } : undefined,
                          open_setup_terminal: collaborationView ? undefined : openProviderSettings,
                          select_provider: composerToolbar ? () => setModelPickerRequest((request) => request + 1) : undefined,
                          start_new_chat: () => startComposingChat(chatProjectId ?? (mobile ? undefined : focusedProject?.id)),
                        }} />
                      ) : msg.role === "system" ? (
                        <CanonicalApprovalMessage
                          chatId={sessionId}
                          message={msg}
                          browserPermissions={browserPermissions}
                          onOpenPermissionMode={!directBotId && !collaborationView ? () => setPermissionModeRequest(value => value + 1) : undefined}
                          submitting={(() => {
                            const approval = canonicalApproval(msg);
                            return approval !== null
                              && submittingApprovalId === `${approval.runId}\0${approval.approvalId}`;
                          })()}
                          permissionMode={approvalPermissionMode}
                          onPermissionMode={onApprovalPermissionMode}
                          onTryAgain={(prompt) => { composer.setText(supervisedToolRetryDraft(composer.text, prompt)); document.querySelector<HTMLTextAreaElement>("[data-slot=chat-composer] textarea")?.focus(); }}
                          onSubmit={onSubmitApproval ? async (runId, approvalId, decision, browserChoice) => {
                            const submissionId = `${runId}\0${approvalId}`;
                            setSubmittingApprovalId(submissionId);
                            return onSubmitApproval(runId, approvalId, decision, browserChoice).then(done => { if (!done) throw new Error("ApprovalUnavailable"); }).finally(() => setSubmittingApprovalId(null));
                          } : undefined}
                        />
                      ) : setupReply ? null : (
                    <AssistantBubble
                      content={msg.content}
                      automaticSlackSummary={msg.metadata?.automaticSlackSummary === true}
                      attachments={msg.attachments}
                      openAttachment={path => openMessageFile(path, true)}
                      openFile={openMessageFile}
                      loadImage={loadShellChatImage}
                      onAction={submitWithHermesSetup}
                    />
                      )}
                    {setupControls ? <div className={setupReply ? undefined : "mt-2.5"}>{setupControls(setupReply ? msg.content : undefined)}</div> : null}
                    {anchoredContent}
                    </div>
                  );
                }}</BotTranscriptMessages>

                {projectSetup.introductionContent ?? (projectSetup.awaitingMessage ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {messages.length === 0 ? "Preparing the first question…" : "Updating project setup…"}
                  </p>
                ) : null)}
                <BotTranscriptFallback placement={botTranscript}/>
                {busy && (
                  <div className="flex items-center gap-2.5 text-sm text-muted-foreground py-1">
                    <div className="flex gap-1">
                      <span className="size-1.5 rounded-full bg-foreground/40 animate-pulse" style={{ animationDelay: "0ms" }} />
                      <span className="size-1.5 rounded-full bg-foreground/40 animate-pulse" style={{ animationDelay: "150ms" }} />
                      <span className="size-1.5 rounded-full bg-foreground/40 animate-pulse" style={{ animationDelay: "300ms" }} />
                    </div>
                  </div>
                )}
                <RoutineOriginApprovals state={routineOrigin} items={routineApprovals.currentChanges} notices={false} label="Pending schedule changes" />
                <RoutineOriginApprovals state={routineOrigin} items={[]} />
              </ConversationContent>
              <ConversationScrollButton />
            </Conversation>
            </div>
            </ChatContextMenu>

            {/* Suggestions + Input */}
            <div className={setupView ? PROJECT_SETUP_COMPOSER_CLASS :
              `mx-auto w-full max-w-[808px] shrink-0 pt-2 ${mobile ? "px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]" : "px-6 pb-5"}`}>
              {mobile && !setupAnswer && !busy && suggestions.length > 0 && (
                <div className="pb-3">
                  <SuggestionChips
                    suggestions={suggestions}
                    onSelect={(text) => submitWithHermesSetup(text)}
                  />
                </div>
              )}
              <BrowserPermissionReminder/>
              {waitingTool ? (
                <SupervisedToolApprovalBar
                  label={`Waiting for you · ${waitingTool.bar}`}
                  onReview={() => document.getElementById(`tool-approval-${waitingTool.id}`)?.scrollIntoView({ block: "center" })}
                />
              ) : null}
              <ManagedTerminalChatInput
                managedTerminalScope={managedTerminalScope}
                terminalDiscovery={terminalDiscovery}
                followUp={visible && sessionId && !directBotId && !waitingTool ? followUp : undefined}
                leadingControls={projectControl}
                toolbarControls={composerToolbar}
                queue={queuePanel}
                attachmentPolicy={attachmentPolicy.error}
                matrixGatewayUrl={matrixGatewayUrl}
                slashInstance={slashInstance}
                slashCatalogLoading={slashCatalogLoading}
                projectSlash={projectSlash}
                isCurrentAuthority={isCurrentAuthority}
                botContext={Boolean(directBotId)}
                botControls={botComposerControls}
                driveContextEnabled={!botIdentityUnknown && !directBotId && providerState.selected?.supportsCompanyDriveContext === true}
                onOpenBotMention={botDraftNavigation.openBotMention}
                key={composerKey} composer={composer} agentClient={agentClient} scope={composerScope} botConsentResources={botExecution.consentResources} botRequiresFullAccess={botPresentation?.requiresFullAccess} permissionMode={directBotId ? botPresentation?.permissionMode ?? "default" : providerState.selected?.permissionMode ?? "supervised"}
                connected={connected && (setupAnswer ? projectSetup.canAnswer : providerReady)}
                busy={busy || projectSetup.pending}
                activeRunId={activeRunId}
                onAbortCurrent={onAbortCurrent}
                onSubmit={submitWithHermesSetup}
                draftRequest={activeDraftRequest}
                onDraftConsumed={consumeDraftRequest}
                setupAnswer={setupAnswer}
                placeholder={projectSetup.placeholder}
                unavailablePlaceholder={!setupAnswer && !providerState.loading && !providerReady
                  ? "Write or dictate a draft — connect a harness to send"
                  : undefined}
                attachmentsEnabled={!botIdentityUnknown && attachmentPolicy.enabled && !setupAnswer}
              />
            </div>
          </div>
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
