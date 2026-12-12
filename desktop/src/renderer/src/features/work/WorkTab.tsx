import { ChatInspectorResizeHandle as ResizeHandle, ProjectSetupLaunchProvider } from "@matrix-os/ui";
import { type WorkLayout, type NarrowWorkPane, type WorkResponsiveState, workLayoutForWidth, effectiveNarrowPane, resizeWork, NAVIGATION_WIDTH, MIN_INSPECTOR_WIDTH, MAX_INSPECTOR_WIDTH, DEFAULT_INSPECTOR_WIDTH, MIN_CHAT_WIDTH, COLLAPSE_RESIZE_THRESHOLD } from "./work-responsive-layout";
import { chatImportSourceVersionUrl, useChatActionRequest } from "@matrix-os/ui";
import type { ChatNavigationRecord } from "@matrix-os/ui";
import { mergeCanonicalChatRecord } from "@matrix-os/ui";
import type { StartAgentChat } from "@matrix-os/ui";
import { chatEventVersionUrl, chatFollowUpSuggestionsUrl, chatMessageVersionUrl, chatReadStateVersionUrl } from "@matrix-os/contracts";
import { ChatAgentsWorkspace, ChatAgentsContent, useChatAgentsNavigation } from "@matrix-os/ui";
import { ChatSharingButton } from "../chat/ChatSharingButton";
import { ChatFileNavigationProvider } from "./ChatFileNavigation";
import { CanonicalChatClientProvider } from "../chat/CanonicalChatClientContext";
import { ArrowLeft, FileText, PanelLeftCloseIcon, PanelRightCloseIcon, PanelRightOpen, SquareTerminal } from "@renderer/lib/hugeicons";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
  type Ref,
  type RefObject,
} from "react";
import type { CanonicalChatDetailResponse, CanonicalChatRecord, TerminalSessionSummary } from "@matrix-os/contracts";
import {
  createCanonicalChatClient,
  createCanonicalChatEventSource,
  type CanonicalChatEventSource,
} from "../../lib/canonical-chat-client";
import { useBoard, type Project } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useCodingAgentWorkspace } from "../../stores/coding-agent-workspace";
import { useProjectView } from "../../stores/project-view";
import type { WorkRoute } from "../../stores/tabs";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import ChatTab from "../chat/ChatTab";
import { WorkChatTitle } from "./WorkChatTitle";
import { openAgentResourceSettings, openProviderSettings } from "../settings/open-provider-settings";
import { useDesktopRabbitCreationRequest } from "../rabbits/new-rabbit-chat";
import { ProjectLanding } from "../project/ProjectLanding";
import ProjectChatsView from "../project/ProjectChatsView";
import ProjectsIndex from "../project/ProjectsIndex";
import { WorkRail } from "./WorkRail";
import { useDesktopRowFork } from "../chat/use-desktop-row-fork";
import { WorkArchiveProvider, WorkArchiveOutlet, useWorkArchiveNavigation } from "./WorkSurfaceRuntime";
import { WorkFilesInspector, type WorkInspectorShowTabRequest } from "./WorkFilesInspector";
import { BotHeaderBindingContext, BotHeaderContext, useSurfaceChromeHost } from "../desktop-shell/SurfaceChrome";
import { useWorkBotHeaderBinding } from "./use-work-bot-header-binding";
import { OS_WINDOW_GESTURE_HEIGHT, OS_WINDOW_PANE_TRIGGER_CLASS_NAME } from "../desktop-shell/OSWindow";
import type { WorkFilesScope } from "./work-files-scope";
import { chatInspectorLayoutKey, useChatInspectorLayout } from "../../stores/files-navigation";
import { canonicalChatRequestId } from "../chat/canonical-chat-submission";
import { openWorkProject, openWorkProjectDraft } from "./work-navigation";
import { useWorkSurfaceRuntime } from "./WorkSurfaceRuntime";
import { useWorkAgentDraftRequest } from "./use-work-agent-draft-request";
import { useWorkAgentProviderCatalog } from "./use-work-agent-provider-catalog";
import { SideChatDraftContext, type SideChatDraftRequest } from "./WorkSurfaceRuntime";

export function ResponsiveWorkInspector({
  detail,
  scope,
  projects,
  visible,
  active,
  layout,
  onClose,
  onOpen,
  width,
  maxWidth,
  onResizeStart,
  onResizeKeyboard,
  onResetWidth,
  closeButtonRef,
  openButtonRef,
  regionRef,
  showInlineControls,
  initialTerminal,
  resolveDraftChatId,
  onDraftTerminalCreated,
  showTabRequest,
}: {
  detail?: CanonicalChatDetailResponse;
  scope?: WorkFilesScope;
  projects: Project[];
  visible: boolean;
  active: boolean;
  layout: WorkLayout;
  onClose: () => void;
  onOpen: () => void;
  width: number;
  maxWidth: number;
  onResizeStart: (event: React.PointerEvent<HTMLDivElement>) => void;
  onResizeKeyboard: (delta: number) => void;
  onResetWidth: () => void;
  closeButtonRef: Ref<HTMLButtonElement>;
  openButtonRef: Ref<HTMLButtonElement>;
  regionRef: Ref<HTMLDivElement>;
  showInlineControls: boolean;
  initialTerminal?: { chatId: string; session: TerminalSessionSummary };
  resolveDraftChatId?: () => Promise<string | null>;
  onDraftTerminalCreated?: (chatId: string, session: TerminalSessionSummary) => void;
  showTabRequest?: WorkInspectorShowTabRequest;
}) {
  return <>
    <div
      ref={regionRef}
      id="work-inspector"
      aria-hidden={!visible}
      hidden={!visible}
      className={!visible ? "hidden" : layout === "narrow"
        ? "absolute inset-0 z-20 flex w-full"
        : "relative flex min-h-0 shrink-0"}
      style={layout === "narrow"
        ? showInlineControls ? undefined : { top: OS_WINDOW_GESTURE_HEIGHT }
        : { width }}
    >
      {visible && layout !== "narrow" ? <ResizeHandle side="left" label="Resize Chat inspector" value={width} min={MIN_INSPECTOR_WIDTH} max={maxWidth} onPointerDown={onResizeStart} onKeyboardResize={onResizeKeyboard} onReset={onResetWidth} /> : null}
      <WorkFilesInspector
        detail={detail}
        scope={scope}
        projects={projects}
        initialTerminal={initialTerminal}
        resolveDraftChatId={resolveDraftChatId}
        onDraftTerminalCreated={onDraftTerminalCreated}
        {...(showTabRequest ? { showTabRequest } : {})}
        active={active && visible}
        className="h-full w-full"
        onClose={showInlineControls ? onClose : undefined}
        closeLabel={layout === "narrow" ? "Back to chat" : "Hide inspector"}
        closeButtonRef={closeButtonRef}
      />
    </div>
    {!visible && showInlineControls && layout !== "narrow" ? (
      <aside aria-label="Show Chat inspector rail" className="flex w-9 shrink-0 items-start justify-center border-l pt-2"
        style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}>
        <PaneButton buttonRef={openButtonRef} label="Show inspector" controls="work-inspector" expanded={false} onClick={onOpen}>
          <PanelRightOpen size={15} aria-hidden />
        </PaneButton>
      </aside>
    ) : null}
  </>;
}

export default function WorkTab(props: ComponentProps<typeof WorkTabContent>) {
  const runtimeSlot = useConnection(state => state.runtimeSlot);
  const userId = useConnection(state => state.userId);
  const authGeneration = useConnection(state => state.authGeneration);
  const hostedArchive = useWorkArchiveNavigation();
  if (hostedArchive) return <ChatAgentsWorkspace><WorkTabContent {...props}/></ChatAgentsWorkspace>;
  return <WorkArchiveProvider key={`${userId}:${runtimeSlot}:${authGeneration}`}><ChatAgentsWorkspace><WorkTabContent {...props} /></ChatAgentsWorkspace></WorkArchiveProvider>;
}

// react-doctor-disable-next-line react-doctor/no-high-complexity-react-function -- The pre-existing Work surface coordinates routes, the rail, hosted Chat chrome and inspectors; this change only removes the live-share suspension wiring. Splitting it belongs in a focused refactor.
function WorkTabContent({
  tabId,
  route,
  projectSlug,
  active,
  visible = active,
  initialChatId,
  initialChatView,
  initialChatTitle,
  sharedScopeId,
}: {
  tabId?: string;
  route: WorkRoute;
  projectSlug?: string;
  active: boolean;
  visible?: boolean;
  initialChatId?: string;
  initialChatView?: "index" | "draft" | "conversation";
  initialChatTitle?: string;
  sharedScopeId?: string;
}) {
  const archiveNavigation = useWorkArchiveNavigation();
  const api = useConnection((state) => state.api);
  const signedIn = useConnection((state) => state.status === "signed-in");
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const verifiedUserId = useConnection((state) => state.userId);
  const projects = useBoard((state) => state.projects);
  const projectsStatus = useBoard((state) => state.projectsStatus);
  const loadProjects = useBoard((state) => state.loadProjects);
  const workRef = useRef<HTMLDivElement>(null);
  const showToolsRef = useRef<HTMLButtonElement>(null);
  const inspectorCloseRef = useRef<HTMLButtonElement>(null);
  const showNavigationRef = useRef<HTMLButtonElement>(null);
  const railBackRef = useRef<HTMLButtonElement>(null);
  const inspectorRegionRef = useRef<HTMLDivElement>(null);
  const [sharedHeaderContainer, setSharedHeaderContainer] = useState<HTMLDivElement | null>(null);
  const measuredWidthRef = useRef(false);
  const pendingFocusRef = useRef<RefObject<HTMLButtonElement | null> | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const pendingEventSourceDisposalRef = useRef<{
    source: CanonicalChatEventSource;
    cancelled: boolean;
  } | null>(null);
  const surfaceChromeHost = useSurfaceChromeHost();
  const hostedChrome = surfaceChromeHost !== null;
  const [botHeaderContainer, setBotHeaderContainer] = useState<HTMLElement | null>(null);
  const hostedRuntime = useWorkSurfaceRuntime();
  const [responsive, setResponsive] = useState<WorkResponsiveState>({
    layout: "narrow",
    navigationOpen: true,
    inspectorOpen: false,
    narrowPane: "chat",
    narrowPaneRouteKey: null,
  });
  const inspectorLayoutKey = verifiedUserId && initialChatId
    ? chatInspectorLayoutKey(verifiedUserId, runtimeSlot || "default", initialChatId) : null;
  const savedInspectorWidth = useChatInspectorLayout(state => inspectorLayoutKey
    ? state.entries.find(entry => entry.key === inspectorLayoutKey)?.layout.width : undefined);
  const [inspectorWidthState, setInspectorWidthState] = useState<{ key: string | null; width: number }>({
    key: inspectorLayoutKey, width: savedInspectorWidth ?? DEFAULT_INSPECTOR_WIDTH,
  });
  const requestedInspectorWidth = inspectorWidthState.key === inspectorLayoutKey
    ? inspectorWidthState.width : savedInspectorWidth ?? DEFAULT_INSPECTOR_WIDTH;
  const setInspectorWidth = (width: number) => {
    const roundedWidth = Math.round(width);
    setInspectorWidthState({ key: inspectorLayoutKey, width: roundedWidth });
    if (inspectorLayoutKey) useChatInspectorLayout.getState().update(inspectorLayoutKey, { width: roundedWidth });
  };
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  const [draftTerminalLaunch, setDraftTerminalLaunch] = useState<{
    chatId: string;
    session: TerminalSessionSummary;
  } | null>(null);
  const activeTitleRecordRef = useRef<CanonicalChatRecord | null>(null);
  const [activeChatTitle, setActiveChatTitle] = useState(initialChatTitle ?? "Chat");
  const updateSharedChatMetadata = useCallback(({ title }: { title: string }) => setActiveChatTitle(title), []);
  const { agentDraftRequest, requestAgentDraft, consumeAgentDraft } = useWorkAgentDraftRequest();
  const [sideChatDraft, setSideChatDraft] = useState<SideChatDraftRequest | null>(null);
  const sideChatDraftSequence = useRef(0);
  const [editingChatTitle, setEditingChatTitle] = useState(false);
  const [renamingChatTitle, setRenamingChatTitle] = useState(false);
  const [renameChatError, setRenameChatError] = useState<string | null>(null);
  const { layout, navigationOpen, inspectorOpen } = responsive;
  // Hosted chrome already removes its sidebar from the measured main pane.
  const navigationSpace = hostedChrome ? 0 : navigationOpen ? NAVIGATION_WIDTH : 36;
  const maxInspectorWidth = Math.max(MIN_INSPECTOR_WIDTH, Math.min(MAX_INSPECTOR_WIDTH, surfaceWidth - navigationSpace - MIN_CHAT_WIDTH));
  const inspectorWidth = Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxInspectorWidth,
    Number.isFinite(requestedInspectorWidth) ? requestedInspectorWidth : DEFAULT_INSPECTOR_WIDTH));
  const localClient = useMemo(() => api ? createCanonicalChatClient(api, { sideChatSession: { authGeneration, runtimeSlot }, followUpSuggestions: true }) : null, [api, authGeneration, runtimeSlot]);
  const localEventSource = useMemo<CanonicalChatEventSource | null>(() => {
    if (hostedRuntime || !api || !visible) return null;
    return createCanonicalChatEventSource({
      openStream({ cursor, signal }) {
        return api.openStream(chatImportSourceVersionUrl(chatEventVersionUrl(chatReadStateVersionUrl(chatFollowUpSuggestionsUrl(chatMessageVersionUrl("/api/chats/events", true))), "2")), {
          accept: "text/event-stream",
          signal,
          timeoutMs: 5 * 60 * 1000,
          headers: { "x-matrix-chat-protocol": "2", ...(cursor === undefined ? {} : { "last-event-id": String(cursor) }) },
        });
      },
    });
  }, [api, authGeneration, hostedRuntime, runtimeSlot, visible]);
  const client = hostedRuntime?.client ?? localClient;
  const { agentId: headerAgentId, report: reportContentBinding } = useWorkBotHeaderBinding({
    client, chatId: initialChatId, sharedScopeId, runtimeSlot, authGeneration, route, projectSlug, initialChatView,
  });
  const agentsNavigation = useChatAgentsNavigation();
  const agentsOpen = Boolean(client?.agents && agentsNavigation?.opened?.client === client.agents);
  const eventSource = hostedRuntime?.eventSource ?? localEventSource;
  const activeChatScopeRef = useRef({ client, chatId: initialChatId });
  activeChatScopeRef.current = { client, chatId: initialChatId };
  const presentationVisible = hostedChrome ? visible : active;
  useEffect(() => {
    if (signedIn && presentationVisible && api && useBoard.getState().projectsStatus === "idle") {
      void loadProjects(api);
    }
  }, [signedIn, presentationVisible, api, projectsStatus, loadProjects]);
  const agentProviderCatalog = useWorkAgentProviderCatalog(projects.length > 0, presentationVisible);
  const routeKey = `${presentationVisible}:${route}:${projectSlug ?? ""}:${initialChatView ?? ""}:${initialChatId ?? ""}`;
  const hasInspector = Boolean(!archiveNavigation?.open && presentationVisible && (route === "chat" || route === "project"));
  const narrowPane = effectiveNarrowPane(responsive, routeKey, hasInspector);
  const inspectorVisible = presentationVisible && hasInspector && (
    ((layout === "wide" || layout === "medium") && inspectorOpen)
    || (layout === "narrow" && narrowPane === "inspector")
  );
  const inspectorExclusive = inspectorVisible && layout === "narrow";

  useEffect(() => {
    const pendingDisposal = pendingEventSourceDisposalRef.current;
    if (pendingDisposal?.source === localEventSource) {
      pendingDisposal.cancelled = true;
      pendingEventSourceDisposalRef.current = null;
    }
    if (!localEventSource) return;
    void localEventSource.start();
    return () => {
      const disposal = { source: localEventSource, cancelled: false };
      pendingEventSourceDisposalRef.current = disposal;
      queueMicrotask(() => {
        if (!disposal.cancelled) disposal.source.dispose();
        if (pendingEventSourceDisposalRef.current === disposal) {
          pendingEventSourceDisposalRef.current = null;
        }
      });
    };
  }, [localEventSource]);

  useEffect(() => {
    if (
      draftTerminalLaunch
      && initialChatId === draftTerminalLaunch.chatId
      && initialChatTitle
      && initialChatTitle !== "New chat"
    ) setDraftTerminalLaunch(null);
  }, [draftTerminalLaunch, initialChatId, initialChatTitle]);

  useLayoutEffect(() => {
    activeTitleRecordRef.current = null;
    setEditingChatTitle(false);
    setRenamingChatTitle(false);
    setRenameChatError(null);
  }, [initialChatId, client]);

  useLayoutEffect(() => {
    if (!active || route !== "project" || !projectSlug) return;
    useProjectView.getState().setView(projectSlug, "chats");
  }, [active, projectSlug, route]);

  useLayoutEffect(() => {
    if (responsive.narrowPaneRouteKey === null || responsive.narrowPaneRouteKey === routeKey) return;
    if (active && layout === "narrow" && responsive.narrowPane === "inspector") {
      pendingFocusRef.current = showNavigationRef;
    }
    setResponsive((current) => ({
      ...current,
      narrowPane: "chat",
      narrowPaneRouteKey: routeKey,
    }));
  }, [active, layout, responsive.narrowPane, responsive.narrowPaneRouteKey, routeKey]);

  useLayoutEffect(() => {
    const node = workRef.current;
    if (!node) return;
    const applyWidth = (width: number) => {
      setSurfaceWidth(Number.isFinite(width) ? Math.max(0, width) : 0);
      const firstMeasurement = !measuredWidthRef.current;
      measuredWidthRef.current = true;
      const nextLayout = width > 0 ? workLayoutForWidth(width, hostedChrome) : "narrow";
      const inspectorFocused = Boolean(
        inspectorRegionRef.current?.contains(document.activeElement),
      );
      setResponsive((current) => {
        if (nextLayout === "narrow" && current.layout !== "narrow" && inspectorFocused) {
          pendingFocusRef.current = showToolsRef;
        }
        return resizeWork(
          current,
          nextLayout,
          routeKey,
          hasInspector,
          inspectorFocused,
          firstMeasurement,
          initialChatView === "draft",
        );
      });
    };
    applyWidth(node.clientWidth);
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === "number") applyWidth(width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasInspector, hostedChrome, initialChatId, layout, navigationOpen, routeKey]);

  useEffect(() => () => resizeCleanupRef.current?.(), []);

  useLayoutEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    target.current?.focus();
    pendingFocusRef.current = null;
  }, [inspectorOpen, layout, narrowPane]);

  const openInspector = useCallback(() => {
    pendingFocusRef.current = hostedChrome ? showToolsRef : inspectorCloseRef;
    setResponsive((current) => layout === "narrow"
      ? { ...current, inspectorOpen: true, narrowPane: "inspector", narrowPaneRouteKey: routeKey }
      : { ...current, inspectorOpen: true, ...(layout === "medium" ? { navigationOpen: false } : {}) });
  }, [hostedChrome, layout, routeKey]);
  // Figma 3b.2 header Files and Terminal (D38): a new request object per click; the inspector focuses the tab it opens.
  const [showTabRequest, setShowTabRequest] = useState<WorkInspectorShowTabRequest | undefined>(undefined);
  const showTabRequestSeq = useRef(0);
  const openInspectorTab = useCallback((tab: WorkInspectorShowTabRequest["tab"]) => {
    openInspector();
    pendingFocusRef.current = null;
    showTabRequestSeq.current += 1;
    setShowTabRequest({ id: showTabRequestSeq.current, tab });
  }, [openInspector]);
  const closeInspector = useCallback(() => {
    pendingFocusRef.current = showToolsRef;
    setResponsive((current) => layout === "narrow"
      ? { ...current, inspectorOpen: false, narrowPane: "chat", narrowPaneRouteKey: routeKey }
      : { ...current, inspectorOpen: false });
  }, [layout, routeKey]);
  const showRail = useCallback(() => {
    pendingFocusRef.current = railBackRef;
    setResponsive((current) => ({
      ...current,
      ...(layout === "narrow" ? { narrowPane: "rail" as const } : { navigationOpen: true, inspectorOpen: layout === "medium" ? false : current.inspectorOpen }),
      narrowPaneRouteKey: routeKey,
    }));
  }, [layout, routeKey]);

  const hideRail = useCallback(() => {
    pendingFocusRef.current = showNavigationRef;
    setResponsive((current) => ({ ...current, navigationOpen: false }));
  }, []);

  const startInspectorResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (layout === "narrow" || event.button !== 0) return;
    event.preventDefault();
    const bounds = workRef.current?.getBoundingClientRect();
    if (!bounds) return;
    resizeCleanupRef.current?.();
    const move = (moveEvent: PointerEvent) => {
      const requested = bounds.right - moveEvent.clientX;
      if (requested <= MIN_INSPECTOR_WIDTH - COLLAPSE_RESIZE_THRESHOLD) {
        closeInspector();
        return;
      }
      setInspectorWidth(Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxInspectorWidth, requested)));
    };
    const captureTarget = event.currentTarget;
    const pointerId = event.pointerId;
    let finished = false;
    const stop = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      captureTarget.removeEventListener("lostpointercapture", stop);
      if (resizeCleanupRef.current === stop) resizeCleanupRef.current = null;
      if (typeof captureTarget.hasPointerCapture === "function"
        && captureTarget.hasPointerCapture(pointerId)) {
        captureTarget.releasePointerCapture(pointerId);
      }
    };
    resizeCleanupRef.current = stop;
    captureTarget.setPointerCapture?.(pointerId);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    captureTarget.addEventListener("lostpointercapture", stop);
  };
  const resizeInspectorWithKeyboard = (delta: number) => {
    if (inspectorWidth + delta < MIN_INSPECTOR_WIDTH) {
      closeInspector();
      return;
    }
    setInspectorWidth(Math.max(MIN_INSPECTOR_WIDTH, Math.min(maxInspectorWidth, inspectorWidth + delta)));
  };
  const showChat = useCallback((focusNavigation = false) => {
    if (focusNavigation) pendingFocusRef.current = showNavigationRef;
    setResponsive((current) => ({
      ...current,
      narrowPane: "chat",
      narrowPaneRouteKey: routeKey,
    }));
  }, [routeKey]);
  const navigateToGlobalDraft = useCallback(() => {
    useCodingAgentWorkspace.getState().requestComposerFocus();
    showChat(layout === "narrow");
    useTabs.getState().openTab({
      kind: "work",
      title: "Chat",
      workRoute: "chat",
      chatView: "draft",
      closable: false,
    });
  }, [layout, showChat]);
  const openAgentDraft = useCallback<StartAgentChat>((text, resources) => {
    const accepted = (hostedRuntime?.requestAgentDraft ?? requestAgentDraft)(text, resources);
    if (!accepted) return;
    navigateToGlobalDraft();
  }, [hostedRuntime, navigateToGlobalDraft, requestAgentDraft]);
  const rabbitCreation = useDesktopRabbitCreationRequest(tabId, client?.agents,
    active && presentationVisible && signedIn && route === "chat" && !sharedScopeId, {
      onOpened: () => { archiveNavigation?.close(); showChat(layout === "narrow"); },
      onSetup: openProviderSettings,
      onStartChat: openAgentDraft,
    });
  const openGlobalDraft = useCallback(() => openAgentDraft("", []), [openAgentDraft]);
  const openCreateProject = useCallback(() => useUi.getState().openCreateProject(), []);
  const selectProject = useCallback((project: Project) => {
    showChat(layout === "narrow");
    openWorkProject(project);
  }, [layout, showChat]);
  const openProjectDraft = useCallback((project: Project) => {
    showChat(layout === "narrow");
    openWorkProjectDraft(project);
  }, [layout, showChat]);
  const selectRailChat = useCallback((record: ChatNavigationRecord, project?: Project) => {
    showChat(layout === "narrow");
    if (project) {
      openWorkProject(project, record.chat.id, record.chat.title);
      return;
    }
    useTabs.getState().openTab({
      kind: "work",
      title: "Chat",
      workRoute: "chat",
      chatId: record.chat.id,
      chatTitle: record.chat.title,
      chatView: "conversation",
      closable: false,
    });
  }, [layout, showChat]);
  const handleRailChatDeleted = useCallback((chatId: string, project?: Project) => {
    if (chatId !== initialChatId) return;
    if (project) {
      showChat(layout === "narrow");
      openWorkProject(project);
      return;
    }
    openGlobalDraft();
  }, [initialChatId, layout, openGlobalDraft, showChat]);
  useLayoutEffect(() => {
    if (!activeTitleRecordRef.current) setActiveChatTitle(initialChatTitle ?? "Chat");
  }, [initialChatId, initialChatTitle, client]);
  const applyRenamedChat = useCallback((incoming: CanonicalChatRecord) => {
    const current = activeTitleRecordRef.current;
    const record = current?.chat.id === incoming.chat.id
      ? mergeCanonicalChatRecord(current, incoming) : incoming;
    if (record.chat.id === activeChatScopeRef.current.chatId) {
      activeTitleRecordRef.current = record;
      setActiveChatTitle(record.chat.title);
    }
    useTabs.getState().updateChatTitle(record.chat.id, record.chat.title);
    hostedRuntime?.projectChat(record);
  }, [hostedRuntime]);
  useEffect(() => {
    const scope = activeChatScopeRef.current;
    if (!scope.client || !scope.chatId || !eventSource) return;
    let active = true;
    const subscription = eventSource.subscribe((event) => {
      if (event.type !== "chat.full_refresh"
        && (event.chatId !== scope.chatId || event.eventType !== "chat.updated")) return;
      if (event.type === "chat.changed" && event.content) {
        applyRenamedChat(event.content.content.record);
        return;
      }
      void scope.client!.getDetail(scope.chatId!, { limit: 1 }).then((detail) => {
        if (active) applyRenamedChat(detail.record);
      }).catch((error: unknown) => {
        console.warn("[work] Title refresh failed:", error instanceof Error ? error.name : "UnknownError");
      });
    });
    return () => { active = false; subscription.dispose(); };
  }, [eventSource, initialChatId, applyRenamedChat]);
  const renameActiveChat = useCallback(async (title: string) => {
    const scope = activeChatScopeRef.current;
    if (!scope.client || !scope.chatId || renamingChatTitle) return;
    setRenamingChatTitle(true);
    setRenameChatError(null);
    try {
      const detail = await scope.client.getDetail(scope.chatId, { limit: 200 });
      const updated = await scope.client.updateTitle(scope.chatId, {
        expectedTitleVersion: detail.record.chat.titleVersion ?? 0,
        title,
      });
      if (activeChatScopeRef.current.client !== scope.client
        || activeChatScopeRef.current.chatId !== scope.chatId) return;
      applyRenamedChat(updated);
      setEditingChatTitle(false);
    } catch (error: unknown) {
      console.warn("[work] active Chat rename failed:", error instanceof Error ? error.name : "UnknownError");
      if (activeChatScopeRef.current.client === scope.client
        && activeChatScopeRef.current.chatId === scope.chatId) {
        setRenameChatError("The Chat could not be renamed. Try again.");
      }
    } finally {
      if (activeChatScopeRef.current.client === scope.client
        && activeChatScopeRef.current.chatId === scope.chatId) {
        setRenamingChatTitle(false);
      }
    }
  }, [applyRenamedChat, renamingChatTitle]);
  const collapseRail = useCallback(() => {
    if (layout === "narrow") showChat(true);
    else hideRail();
  }, [hideRail, layout, showChat]);

  useEffect(() => {
    if (!active || layout !== "medium" || !inspectorVisible) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      pendingFocusRef.current = showToolsRef;
      setResponsive((current) => ({ ...current, inspectorOpen: false }));
    };
    window.addEventListener("keydown", dismissOnEscape);
    return () => window.removeEventListener("keydown", dismissOnEscape);
  }, [active, inspectorVisible, layout]);

  const resolveDraftChatId = useCallback(async (): Promise<string | null> => {
    if (!client) return null;
    const project = route === "project"
      ? projects.find((candidate) => candidate.slug === projectSlug)
      : undefined;
    const projectId = project?.id ?? (route === "project" ? projectSlug : undefined);
    try {
      const record = await client.create({
        clientRequestId: canonicalChatRequestId(),
        title: "New chat",
        ...(projectId ? { projectId } : {}),
      });
      return record.chat.id;
    } catch (error: unknown) {
      console.warn("[work] draft Chat creation for Terminal failed:", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  }, [client, projectSlug, projects, route]);
  const handleDraftTerminalCreated = useCallback((chatId: string, session: TerminalSessionSummary) => {
    setDraftTerminalLaunch({ chatId, session });
    if (route === "project" && projectSlug) {
      useTabs.getState().openTab({
        kind: "work",
        title: "Chat",
        workRoute: "project",
        projectSlug,
        chatId,
        chatView: "draft",
        closable: false,
      });
      return;
    }
    useTabs.getState().openTab({
      kind: "work",
      title: "Chat",
      workRoute: "chat",
      chatId,
      chatView: "draft",
      closable: false,
    });
  }, [projectSlug, route]);

  const renderInspector = (detail: CanonicalChatDetailResponse) => (
    <ResponsiveWorkInspector
      detail={detail}
      projects={projects}
      visible={inspectorVisible}
      active={active && inspectorVisible}
      layout={layout}
      onClose={closeInspector}
      onOpen={openInspector}
      width={inspectorWidth}
      maxWidth={maxInspectorWidth}
      onResizeStart={startInspectorResize}
      onResizeKeyboard={resizeInspectorWithKeyboard}
      onResetWidth={() => setInspectorWidth(DEFAULT_INSPECTOR_WIDTH)}
      closeButtonRef={inspectorCloseRef}
      openButtonRef={showToolsRef}
      regionRef={inspectorRegionRef}
      showInlineControls={!hostedChrome}
      initialTerminal={draftTerminalLaunch?.chatId === detail.record.chat.id ? draftTerminalLaunch : undefined}
      showTabRequest={showTabRequest}
    />
  );
  const draftScope = useMemo<WorkFilesScope>(() => {
    if (route !== "project") return { kind: "home", chatId: "draft:global" };
    const project = projects.find((candidate) => candidate.slug === projectSlug);
    return project
      ? { kind: "project", chatId: `draft:${project.slug}`, projectId: project.slug, label: project.name }
      : { kind: "unavailable", chatId: `draft:${projectSlug ?? "project"}` };
  }, [projectSlug, projects, route]);
  const draftInspector = !initialChatId && hasInspector ? (
    <ResponsiveWorkInspector
      scope={draftScope}
      projects={projects}
      visible={inspectorVisible}
      active={active && inspectorVisible}
      layout={layout}
      onClose={closeInspector}
      onOpen={openInspector}
      width={inspectorWidth}
      maxWidth={maxInspectorWidth}
      onResizeStart={startInspectorResize}
      onResizeKeyboard={resizeInspectorWithKeyboard}
      onResetWidth={() => setInspectorWidth(DEFAULT_INSPECTOR_WIDTH)}
      closeButtonRef={inspectorCloseRef}
      openButtonRef={showToolsRef}
      regionRef={inspectorRegionRef}
      showInlineControls={!hostedChrome}
      resolveDraftChatId={resolveDraftChatId}
      onDraftTerminalCreated={handleDraftTerminalCreated}
      showTabRequest={showTabRequest}
    />
  ) : null;
  const canonicalInspector = initialChatId ? renderInspector : undefined;
  const selectedProject = projects.find(project => project.slug === projectSlug);
  const projectChats = projectSlug ? <ProjectChatsView projectId={projectSlug} active={active} visible={visible} initialChatId={initialChatId} initialView={initialChatView} eventSource={eventSource ?? undefined} externalNavigation renderInspector={canonicalInspector} inspectorExclusive={inspectorExclusive} allowLegacyFallback={false}
    sharedHeaderContainer={sharedHeaderContainer} onSharedChatMetadata={updateSharedChatMetadata} /> : null;
  const projectCenter = selectedProject
    ? <ProjectSetupLaunchProvider key={`${selectedProject.id}:${api?.baseUrl}:${runtimeSlot}:${authGeneration}`}><ProjectLanding project={selectedProject} client={client ?? undefined} eventSource={eventSource ?? undefined} active={active} onSelectChat={record => selectRailChat(record, selectedProject)} showMetadata={!initialChatId && initialChatView !== "draft"}>{projectChats}</ProjectLanding></ProjectSetupLaunchProvider>
    : projectChats;
  const content = route === "chat"
    ? <ChatTab tabId={tabId} active={active} visible={visible} initialChatId={initialChatId} initialView={initialChatView}
        sharedScopeId={sharedScopeId} sharedHeaderContainer={sharedHeaderContainer}
        onSharedChatMetadata={updateSharedChatMetadata}
        draftRequest={hostedRuntime ? hostedRuntime.agentDraftRequest : agentDraftRequest} eventSource={eventSource ?? undefined}
        onDraftConsumed={hostedRuntime ? hostedRuntime.consumeAgentDraft : consumeAgentDraft}
        externalNavigation renderInspector={canonicalInspector} inspectorExclusive={inspectorExclusive} allowLegacyFallback={false} />
    : route === "projects"
      ? <ProjectsIndex />
      : projectSlug
        ? projectCenter
        : null;

  const openBotChat = useCallback((chatId: string) => {
    archiveNavigation?.close();
    showChat(layout === "narrow");
    useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false });
  }, [archiveNavigation, layout, showChat]);
  const navigationVisible = layout === "narrow" ? narrowPane === "rail" : navigationOpen;
  const rowFork = useDesktopRowFork(hostedRuntime ? null : api, (record) => selectRailChat(record));
  const navigationRail = useMemo(() => (
    <WorkRail
      client={client} rowFork={rowFork}
      eventSource={eventSource ?? undefined}
      projects={projects}
      active={active}
      visible={visible && navigationVisible}
      newChatShortcutActive={active && route === "chat"}
      activeChatId={initialChatId}
      activeProjectSlug={route === "project" ? projectSlug : undefined}
      className="w-full flex-1"
      onCollapse={collapseRail}
      showCollapseControl={!hostedChrome}
      onNewGlobalChat={openGlobalDraft}
      onCreateProject={openCreateProject}
      onSelectProject={selectProject}
      onNewProjectChat={openProjectDraft}
      onSelectChat={selectRailChat}
      onChatMoved={(record, project) => {
        if (record.chat.id === initialChatId) selectRailChat(record, project);
      }}
      onChatDeleted={handleRailChatDeleted}
      onChatRenamed={applyRenamedChat}
      onOpenAgents={() => { if (layout === "narrow") showChat(); }}
      onStartAgentChat={openAgentDraft}
      onOpenBotChat={openBotChat}
    />
  ), [active, visible, navigationVisible, applyRenamedChat, client, collapseRail, eventSource, handleRailChatDeleted, hostedChrome, initialChatId, openAgentDraft, openBotChat, openCreateProject, openGlobalDraft, openProjectDraft, projectSlug, projects, route, rowFork, selectProject, selectRailChat, layout, showChat]);
  // Studio row menu Rename (L10.1) opens this chat and asks its title editor to start.
  useChatActionRequest(initialChatId && !sharedScopeId && initialChatId !== draftTerminalLaunch?.chatId ? initialChatId : null, "rename",
    () => { setRenameChatError(null); setEditingChatTitle(true); });
  const chromeTitle = useMemo(() => initialChatId && initialChatId !== draftTerminalLaunch?.chatId
    ? <WorkChatTitle title={activeChatTitle} shared={Boolean(sharedScopeId)} editing={editingChatTitle}
        renaming={renamingChatTitle} onCommit={(title) => { void renameActiveChat(title); }}
        onCancel={() => setEditingChatTitle(false)} onEdit={() => { setRenameChatError(null); setEditingChatTitle(true); }} />
    : route === "projects" ? "Chat" : undefined, [
      activeChatTitle,
      draftTerminalLaunch?.chatId,
      editingChatTitle,
      initialChatId,
      renameActiveChat,
      renamingChatTitle,
      route,
      sharedScopeId,
    ]);
  const sharingControl = useMemo(() => api && initialChatId ? (
    <ChatSharingButton key={`${runtimeSlot}:${authGeneration}:${initialChatId}`} api={api} chatId={initialChatId} copyText={async (text) => { await navigator.clipboard.writeText(text); }} />
  ) : null, [api, initialChatId, runtimeSlot, authGeneration]);
  const sharedChromeSlot = useMemo(() => (
    <div ref={setSharedHeaderContainer} data-slot="desktop-shared-chat-controls"
      className="no-drag pointer-events-auto flex items-center gap-1">
      {sharedScopeId ? null : sharingControl}
    </div>
  ), [sharedScopeId, sharingControl]);
  const chromeSpec = useMemo(() => ({ hideTitle: Boolean(archiveNavigation?.open), showTitle: agentsOpen,
    titleLayout: !agentsOpen && headerAgentId ? "identity" as const : undefined,
    title: agentsOpen ? agentsNavigation?.opened?.title ?? "Your AI team" : headerAgentId
      ? <div ref={setBotHeaderContainer} data-slot="desktop-bot-header" className="no-drag pointer-events-auto h-12 min-w-0 w-full" />
      : chromeTitle,
    leftPaneWidth: hostedChrome || (layout !== "narrow" && navigationVisible) ? NAVIGATION_WIDTH : 0,
    actionsBeforeRightPane: true,
    rightPaneWidth: !agentsOpen && layout !== "narrow" && inspectorVisible ? inspectorWidth : 0,
    rightActions: archiveNavigation?.open || agentsOpen ? null : hasInspector ? (
      <div className="flex items-center gap-1">
        {sharedChromeSlot}
        <PaneButton label="Files" controls="work-inspector" compact onClick={() => openInspectorTab("files")}>
          <FileText size={15} aria-hidden />
        </PaneButton>
        <PaneButton label="New terminal" controls="work-inspector" compact onClick={() => openInspectorTab("new-terminal")}>
          <SquareTerminal size={15} aria-hidden />
        </PaneButton>
        <PaneButton
          buttonRef={showToolsRef}
          label={inspectorVisible ? "Hide inspector" : "Show inspector"}
          controls="work-inspector"
          expanded={inspectorVisible}
          compact
          onClick={inspectorVisible ? closeInspector : openInspector}
        >
          {inspectorVisible
            ? <PanelRightCloseIcon size={15} aria-hidden />
            : <PanelRightOpen size={15} aria-hidden />}
        </PaneButton>
      </div>
    ) : sharedChromeSlot,
  }), [archiveNavigation?.open, agentsOpen, agentsNavigation?.opened?.title, headerAgentId, sharedChromeSlot, chromeTitle, closeInspector, hasInspector, hostedChrome, inspectorVisible, inspectorWidth, layout, navigationVisible, openInspector, openInspectorTab]);

  useLayoutEffect(() => {
    if (!surfaceChromeHost) return;
    surfaceChromeHost.setChrome(chromeSpec);
    return () => surfaceChromeHost.setChrome(null);
  }, [chromeSpec, surfaceChromeHost]);

  return (
    <CanonicalChatClientProvider api={api} client={client} runtimeSlot={runtimeSlot} authGeneration={authGeneration}>
    <SideChatDraftContext.Provider value={{ pending: sideChatDraft,
      request: (chatId, text) => { setSideChatDraft({ id: ++sideChatDraftSequence.current, chatId, text }); showChat(); },
      consume: (id) => setSideChatDraft(current => current?.id === id ? null : current),
    }}>
    <ChatFileNavigationProvider key={`${runtimeSlot}:${authGeneration}`} scopeKey={`${route}:${projectSlug ?? ""}:${initialChatId ?? "draft"}`} reveal={openInspector}>
    <div
      ref={workRef}
      data-chat-notification-host={!hostedChrome || undefined}
      /* Hosted in Studio, the shared subheader (40px, Figma 3b.2/4.2) overlays the top; content starts below it. */
      className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${hostedChrome && hasInspector ? "[&_[data-slot=shared-chat-surface]]:pt-10" : ""}`}
      style={{ paddingTop: hostedChrome && agentsOpen ? "2.5rem" : undefined }}
      data-chat-header-reserved={hostedChrome && (hasInspector || agentsOpen) || undefined}
      data-layout={layout}
      data-pane={layout === "narrow" ? narrowPane : undefined}
    >
      {renameChatError ? (
        <div role="alert" className="shrink-0 border-b px-3 py-2 text-xs" style={{ borderColor: "var(--border-subtle)", color: "var(--danger-text)" }}>
          {renameChatError}
        </div>
      ) : null}
      {!hostedChrome && layout === "narrow" && narrowPane === "chat" ? (
        <header
          aria-label="Chat pane controls"
          className="flex h-10 shrink-0 items-center gap-1 border-b px-2"
          style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
        >
          <PaneButton
            buttonRef={showNavigationRef}
            label="Show Chat navigation"
            controls="work-navigation-pane"
            expanded={false}
            onClick={showRail}
          >
            <PanelLeftCloseIcon size={15} aria-hidden />
          </PaneButton>
          <span className="flex-1 truncate px-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
            Chat
          </span>
          {hasInspector ? (
            <PaneButton
              buttonRef={showToolsRef}
              label="Show inspector"
              controls="work-inspector"
              expanded={false}
              onClick={openInspector}
            >
              <PanelRightOpen size={15} aria-hidden />
            </PaneButton>
          ) : null}
        </header>
      ) : null}
      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {!hostedChrome ? <div
          id="work-navigation-pane"
          hidden={(layout === "narrow" && narrowPane !== "rail") || (layout !== "narrow" && !navigationOpen)}
          className={layout === "narrow"
            ? narrowPane === "rail" ? "flex min-h-0 min-w-0 flex-1 flex-col" : "hidden"
            : navigationOpen ? "relative flex min-h-0 shrink-0 flex-col" : "hidden"}
          style={layout !== "narrow" && navigationOpen ? { width: NAVIGATION_WIDTH } : undefined}
        >
          {layout === "narrow" ? (
            <header
              className="flex h-10 shrink-0 items-center gap-2 border-b px-2"
              style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
            >
              <PaneButton buttonRef={railBackRef} label="Back to chat" onClick={() => showChat(true)}>
                <ArrowLeft size={15} aria-hidden />
              </PaneButton>
              <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>Chat navigation</span>
            </header>
          ) : null}
          {navigationRail}
        </div> : null}
        {!hostedChrome && layout !== "narrow" && !navigationOpen ? (
          <aside
            aria-label="Show Chat navigation rail"
            className="flex w-9 shrink-0 items-start justify-center border-r pt-2"
            style={{ borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
          >
            <PaneButton buttonRef={showNavigationRef} label="Show Chat navigation" controls="work-navigation-pane" expanded={false} onClick={showRail}>
              <PanelLeftCloseIcon size={15} aria-hidden />
            </PaneButton>
          </aside>
        ) : null}
        <div
          hidden={layout === "narrow" && narrowPane === "rail"}
          className={layout === "narrow" && narrowPane === "rail"
            ? "hidden"
            : "relative flex min-h-0 min-w-0 flex-1 overflow-hidden"}
        >
          <BotHeaderBindingContext.Provider value={sharedScopeId ? null : reportContentBinding}>
          <BotHeaderContext.Provider value={!agentsOpen && headerAgentId ? botHeaderContainer : null}>
          <ChatAgentsContent onOpenResourceSettings={openAgentResourceSettings} hostedChrome client={client?.agents} scopeKey={`${route}:${projectSlug ?? ""}:${initialChatView ?? ""}:${initialChatId ?? "draft"}`}
            onOpenBotChat={openBotChat} providerCatalog={agentProviderCatalog} agentCreation={rabbitCreation}>
            <WorkArchiveOutlet client={client} projects={projects} onOpenChat={(chatId) => {
              void client?.getDetail(chatId, { limit: 1 }).then((detail) => { if (detail) selectRailChat(detail.record); }).catch((error: unknown) => {
                console.warn("[work] Restored chat could not open:", error instanceof Error ? error.name : "UnknownError");
              });
            }}>{content}{draftInspector}</WorkArchiveOutlet>
          </ChatAgentsContent>
          </BotHeaderContext.Provider>
          </BotHeaderBindingContext.Provider>
        </div>
      </div>
    </div>
    </ChatFileNavigationProvider>
    </SideChatDraftContext.Provider>
    </CanonicalChatClientProvider>
  );
}

function PaneButton({
  buttonRef,
  label,
  controls,
  expanded,
  compact = false,
  onClick,
  children,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  label: string;
  controls?: string;
  expanded?: boolean;
  compact?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-controls={controls}
      aria-expanded={expanded}
      aria-pressed={expanded}
      title={label}
      className={compact
        ? OS_WINDOW_PANE_TRIGGER_CLASS_NAME
        : "flex size-7 shrink-0 items-center justify-center rounded-md border outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]"}
      style={compact ? { color: "var(--text-secondary)" } : { borderColor: "var(--border-subtle)", color: "var(--text-tertiary)" }}
      onPointerDown={compact ? (event) => event.stopPropagation() : undefined}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
