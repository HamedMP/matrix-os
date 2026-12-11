import { constrainFloatingWindow, WindowResizeControls } from "@matrix-os/ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { DESKTOP_Z_INDEX, NATIVE_DESKTOP_LAYOUT } from "../../design/layering";
import type {
  DesktopSurface,
  DesktopSurfaceBounds,
  DesktopTransition,
} from "../../stores/desktop-surfaces";
import type { Tab } from "../../stores/tabs";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { isSettingsSectionId, SettingsSidebar, type SettingsSectionId } from "../settings/SettingsView";
import { useUi } from "../../stores/ui";
import type { NativeDesktopMode } from "../../stores/native-desktop-mode";
import {
  OSWindow,
  OS_WINDOW_SIDEBAR_WIDTH,
  TopBar,
  TrafficLights,
} from "./OSWindow";
import { WindowChromeProvider, type WindowChrome } from "@matrix-os/ui/desktop";
import { BotDetailsContext, SurfaceChromeContext, type SurfaceChromeSpec } from "./SurfaceChrome";
import SurfaceIcon from "./SurfaceIcon";
import { OSWindowStudioHeader, STUDIO_WINDOW_HEADER_HEIGHT } from "./StudioWindowHeader";
import { HostedWorkSidebar, HOSTED_WORK_SIDEBAR_WIDTH } from "../work/HostedWorkSidebar";
import { WorkSurfaceRuntimeProvider } from "../work/WorkSurfaceRuntime";
import { MATRIX_FILE_DRAG_TYPE } from "../chat/attachments/matrix-file-attachment";

export function shouldActivateDesktopPane(input: {
  active: boolean;
  visible: boolean;
  overlayOpen: boolean;
  isNativeEmbed: boolean;
  isDesktopHidden: boolean;
  isDesktopTransition: boolean;
}): boolean {
  if (!input.active || !input.visible) return false;
  if (input.isNativeEmbed && (input.overlayOpen || input.isDesktopHidden || input.isDesktopTransition)) {
    return false;
  }
  return true;
}

function desktopWindowMotion(tabId: string, bounds: DesktopSurfaceBounds): CSSProperties {
  let hash = 0;
  for (const character of tabId) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  const direction = Math.abs(hash) % 3;
  const variation = (Math.abs(hash >> 3) % 37) - 18;
  const shell = typeof document !== "undefined"
    ? document.querySelector<HTMLElement>("[data-native-desktop-shell]")
    : null;
  const viewportWidth = shell?.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1280);
  const edge = direction === 0
    ? { x: `${variation}px`, y: `${12 - bounds.y - bounds.height}px` }
    : direction === 1
      ? { x: `${12 - bounds.x - bounds.width}px`, y: `${variation}px` }
      : { x: `${viewportWidth - 12 - bounds.x}px`, y: `${variation}px` };
  return {
    "--desktop-exit-x": edge.x,
    "--desktop-exit-y": edge.y,
  } as CSSProperties;
}

export default function DesktopSurfaceFrame({
  tab,
  surface,
  active,
  tabWorkspaceActive,
  overlayOpen,
  presentation,
  interactionScale = 1,
  viewport,
  workspaceRevision = "",
  desktopTransition = null,
  desktopHiddenSurfaceIds = [],
  onFocus,
  onClose,
  onMinimize,
  onMaximize,
  onBoundsChange,
  studioChrome,
}: {
  /** WS-9 `studio_v2_ws9`: windows get the Figma 8.3 identity header; `subtitle` names the computer. */
  studioChrome?: { subtitle: string };
  tab: Tab;
  surface: DesktopSurface;
  active: boolean;
  tabWorkspaceActive: boolean;
  overlayOpen: boolean;
  presentation: NativeDesktopMode;
  interactionScale?: number;
  viewport?: { width: number; height: number };
  workspaceRevision?: string;
  desktopTransition?: DesktopTransition | null;
  desktopHiddenSurfaceIds?: readonly string[];
  onFocus: () => void;
  onClose: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
  onBoundsChange: (bounds: DesktopSurfaceBounds) => void;
}) {
  const isCanvas = presentation === "canvas";
  const isDesktopWindow = surface.mode === "window";
  const isTabbed = !isCanvas && surface.mode === "tab";
  const isDesktopTransition = !isCanvas
    && desktopTransition?.surfaceIds.includes(surface.tabId) === true;
  const isDesktopHidden = !isCanvas
    && desktopHiddenSurfaceIds?.includes(surface.tabId) === true;
  const isWindow = isDesktopWindow
    || isDesktopHidden
    || isDesktopTransition
    || (isCanvas && surface.mode !== "closed" && surface.mode !== "minimized");
  const visible = isCanvas
    ? isWindow
    : isDesktopHidden || isDesktopTransition || (isDesktopWindow && !tabWorkspaceActive) || (isTabbed && tabWorkspaceActive && active);
  const interactive = visible && active;
  const isNativeEmbed = tab.kind === "home" || tab.kind === "app" || tab.kind === "browser" || tab.kind === "vscode";
  const nativeClearance = isNativeEmbed && !isCanvas && viewport;
  const minimum = { width: Math.min(440, surface.bounds.width), height: Math.min(300, surface.bounds.height) };
  const bounds = nativeClearance
    ? constrainFloatingWindow(surface.bounds, nativeClearance, minimum, undefined, { resizeTargetClearance: NATIVE_DESKTOP_LAYOUT.resizeHandleSize })
    : surface.bounds;
  const changeBounds = useCallback((next: DesktopSurfaceBounds) => onBoundsChange(nativeClearance
    ? constrainFloatingWindow(next, nativeClearance, minimum, bounds, { resizeTargetClearance: NATIVE_DESKTOP_LAYOUT.resizeHandleSize })
    : next), [nativeClearance, minimum.width, minimum.height, bounds, onBoundsChange]);
  const isWorkSurface = tab.kind === "work"
    || tab.kind === "chat"
    || tab.kind === "projects"
    || tab.kind === "project";
  const sidebarOwnsChrome = isWorkSurface
    || tab.kind === "terminal"
    || tab.kind === "terminals"
    || tab.kind === "settings"
    || tab.kind === "notes";
  const sidebarHidesTitle = isWorkSurface
    || tab.kind === "terminal"
    || tab.kind === "terminals"
    || tab.kind === "settings"
    || tab.kind === "notes";
  const requestedSettingsSection = useUi((state) => state.requestedSettingsSection);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("agents-providers");
  useEffect(() => {
    if (tab.kind !== "settings" || !requestedSettingsSection) return;
    if (isSettingsSectionId(requestedSettingsSection)) setSettingsSection(requestedSettingsSection);
    useUi.getState().clearRequestedSettingsSection();
  }, [requestedSettingsSection, tab.kind]);
  const paneActive = shouldActivateDesktopPane({
    active,
    visible,
    overlayOpen,
    isNativeEmbed,
    isDesktopHidden,
    isDesktopTransition,
  });
  const interactionCleanupRef = useRef<(() => void) | null>(null);
  const [botDetailsHost, setBotDetailsHost] = useState<HTMLElement | null>(null);
  const [surfaceChrome, setSurfaceChrome] = useState<SurfaceChromeSpec | null>(null);
  const surfaceChromeHost = useMemo(() => ({ setChrome: setSurfaceChrome }), []);

  useEffect(() => () => interactionCleanupRef.current?.(), []);

  const startPointerInteraction = useCallback((
    event: ReactPointerEvent,
  ) => {
    if (!isWindow || event.button !== 0) return;
    const target = event.target;
    if (target instanceof Element && target.closest("button,[role='button'],input,a")) return;
    event.preventDefault();
    interactionCleanupRef.current?.();
    onFocus();
    const startX = event.clientX;
    const startY = event.clientY;
    const initial = bounds;
    const move = (pointerEvent: PointerEvent) => {
      const scale = Math.max(0.01, interactionScale);
      const deltaX = (pointerEvent.clientX - startX) / scale;
      const deltaY = (pointerEvent.clientY - startY) / scale;
      changeBounds({ ...initial, x: initial.x + deltaX, y: initial.y + deltaY });
    };
    const captureTarget = event.currentTarget as HTMLElement;
    const pointerId = event.pointerId;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", finish);
      captureTarget.removeEventListener("lostpointercapture", finish);
      if (interactionCleanupRef.current === finish) interactionCleanupRef.current = null;
      if (typeof captureTarget.hasPointerCapture === "function"
        && captureTarget.hasPointerCapture(pointerId)) {
        captureTarget.releasePointerCapture(pointerId);
      }
    };
    interactionCleanupRef.current = finish;
    captureTarget.setPointerCapture?.(pointerId);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", finish);
    captureTarget.addEventListener("lostpointercapture", finish);
  }, [interactionScale, isWindow, changeBounds, onFocus, bounds]);

  // D-13: an app that draws the window's controls itself (Files, Figma 36.1) claims them, and the
  // identity header steps aside while it does.
  const [chromeClaimed, setChromeClaimed] = useState(false);
  const claimChrome = useCallback(() => {
    setChromeClaimed(true);
    return () => setChromeClaimed(false);
  }, []);
  const windowChrome = useMemo<WindowChrome | null>(() => (isWindow && studioChrome ? {
    controls: <TrafficLights onClose={onClose} onMinimize={onMinimize} onMaximize={onMaximize} />,
    dragHandlers: {
      onPointerDown: (event) => startPointerInteraction(event as ReactPointerEvent),
      onDoubleClick: () => onMaximize(),
    },
    claim: claimChrome,
  } : null), [claimChrome, isWindow, onClose, onMaximize, onMinimize, startPointerInteraction, studioChrome]);

  if (surface.mode === "closed") return null;

  const layoutRevision = [
    surface.mode,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    presentation,
    workspaceRevision,
  ].join(":");

  const frameStyle: CSSProperties = isWindow ? {
    left: `${bounds.x}px`,
    top: `${bounds.y}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
    zIndex: surface.zIndex,
    display: visible ? "flex" : "none",
    ...(isDesktopTransition ? {
      ...desktopWindowMotion(surface.tabId, bounds),
      animation: desktopTransition?.phase === "hiding"
        ? "native-desktop-window-hide 280ms cubic-bezier(0.22, 1, 0.36, 1) both"
        : "native-desktop-window-show 280ms cubic-bezier(0.22, 1, 0.36, 1) both",
      pointerEvents: "none",
    } : isDesktopHidden ? {
      ...desktopWindowMotion(surface.tabId, bounds),
      transform: "translate3d(var(--desktop-exit-x), var(--desktop-exit-y), 0)",
      pointerEvents: "none",
    } : {}),
    borderRadius: "var(--radius-lg)",
    border: `1px solid ${active ? "var(--border-default)" : "var(--border-subtle)"}`,
    boxShadow: active ? "var(--shadow-3)" : "var(--shadow-2)",
  } : {
    inset: 0,
    zIndex: DESKTOP_Z_INDEX.nativeDesktopTabSurface,
    display: visible ? "flex" : "none",
    borderRadius: 0,
    border: 0,
    boxShadow: "none",
  };
  const workChatTitle = isWorkSurface && tab.chatId
    ? surfaceChrome?.title ?? tab.chatTitle ?? "Chat"
    : undefined;
  const studioWindow = Boolean(isWindow && studioChrome);
  const studioHeader = studioWindow && studioChrome && !chromeClaimed ? (
    <OSWindowStudioHeader
      title={typeof workChatTitle === "string" ? workChatTitle : tab.title}
      subtitle={studioChrome.subtitle}
      icon={<SurfaceIcon tab={tab} size={14} />}
      actions={surfaceChrome?.leftActions || surfaceChrome?.rightActions
        ? <>{surfaceChrome.leftActions}{surfaceChrome.rightActions}</>
        : undefined}
      panelLabel={isWorkSurface ? "Toggle Chat sidebar" : "Toggle sidebar"}
      onClose={onClose}
      onMinimize={onMinimize}
      onMaximize={onMaximize}
      onDragStart={(event) => startPointerInteraction(event)}
    />
  ) : null;
  const showsSurfaceTopBar = !studioWindow && (isWindow
    || isWorkSurface
    || Boolean(workChatTitle)
    || Boolean(surfaceChrome && (!isWorkSurface || surfaceChrome.rightActions)));

  const frame = (
    <SurfaceChromeContext.Provider value={surfaceChromeHost}>
    <OSWindow
      surfaceId={tab.id}
      sidebarWidth={tab.kind === "settings" ? 248 : isWorkSurface ? HOSTED_WORK_SIDEBAR_WIDTH : undefined}
      sidebar={tab.kind === "settings" ? (
        <SettingsSidebar section={settingsSection} onSectionChange={setSettingsSection} />
      ) : isWorkSurface ? (
        <HostedWorkSidebar tab={tab} active={visible} searchShortcutActive={paneActive} />
      ) : undefined}
      safeAreaLayout={sidebarOwnsChrome ? "sidebar" : "pane"}
      topBarReservesSafeArea={isWindow || !isWorkSurface}
      header={studioHeader}
      headerHeight={STUDIO_WINDOW_HEADER_HEIGHT}
      topBar={showsSurfaceTopBar ? (
        <TopBar
          title={surfaceChrome?.hideTitle ? undefined : workChatTitle ?? (sidebarHidesTitle && !surfaceChrome?.showTitle ? undefined : surfaceChrome ? surfaceChrome.title : tab.title)}
          titleLayout={surfaceChrome?.titleLayout}
          leftActions={surfaceChrome?.leftActions}
          rightActions={surfaceChrome?.rightActions}
          leftPaneWidth={surfaceChrome?.leftPaneWidth ?? (isWorkSurface ? HOSTED_WORK_SIDEBAR_WIDTH : undefined)}
          rightPaneWidth={surfaceChrome?.rightPaneWidth}
          actionsBeforeRightPane={surfaceChrome?.actionsBeforeRightPane}
          showSidebarTrigger={isWorkSurface}
          sidebarTriggerLabel="Toggle Chat sidebar"
          showWindowControls={isWindow}
          chromePlacement={sidebarOwnsChrome ? "sidebar" : "full-width"}
          sidebarWidth={sidebarOwnsChrome ? OS_WINDOW_SIDEBAR_WIDTH : undefined}
          onClose={onClose}
          onMinimize={onMinimize}
          onMaximize={onMaximize}
          onDragStart={isWindow ? (event) => startPointerInteraction(event) : undefined}
        />
      ) : null}
      role={isWindow && visible ? "dialog" : undefined}
      aria-label={isWindow && visible ? `${tab.title} window` : undefined}
      aria-hidden={!visible}
      onContextMenu={(event) => event.stopPropagation()}
      frameControls={isWindow && visible ? (
        <WindowResizeControls bounds={bounds} scale={interactionScale}
          placement={isNativeEmbed ? "outside" : "inside"}
          minimum={minimum}
          onFocus={onFocus} onBoundsChange={changeBounds} />
      ) : undefined}
      data-window-click-buffer={isWindow && visible && !isDesktopHidden && !isDesktopTransition || undefined}
      data-surface-mode={surface.mode}
      data-chat-notification-host={isWorkSurface || undefined}
      data-active={active || undefined}
      className={`pointer-events-auto absolute min-h-0 min-w-0 flex-col ${isNativeEmbed && isWindow ? "overflow-visible" : "overflow-hidden"} transition-[box-shadow,border-color] duration-150`}
      style={frameStyle}
      onPointerDown={isWindow ? onFocus : undefined}
      onDragEnterCapture={event => {
        if (!isWorkSurface || active || !visible || overlayOpen || isDesktopHidden || isDesktopTransition) return;
        const types = event.dataTransfer?.types;
        if (types?.includes(MATRIX_FILE_DRAG_TYPE) || types?.includes("Files")) onFocus();
      }}
    >
      <BotDetailsContext.Provider value={isWorkSurface ? botDetailsHost : null}>
      <div
        ref={isWorkSurface ? setBotDetailsHost : undefined}
        key="surface-content"
        data-testid={`desktop-surface-content-${tab.kind}`}
        data-bot-details-host={isWorkSurface || undefined}
        style={isWorkSurface ? { "--matrix-bot-details-overlay-layer": DESKTOP_Z_INDEX.popover } as CSSProperties : undefined}
        className="relative flex min-h-0 flex-1 flex-col"
        inert={!interactive ? true : undefined}
      >
        <TabErrorBoundary tabTitle={tab.title} onClose={onClose}>
          <WindowChromeProvider value={windowChrome}>
          <TabPane
            tab={tab}
            active={paneActive}
            visible={tab.kind === "settings" || tab.kind === "app" ? visible && !isDesktopHidden && !isDesktopTransition : visible}
            layoutRevision={layoutRevision}
            visualScale={presentation === "canvas" ? interactionScale : 1}
            settingsSection={tab.kind === "settings" ? settingsSection : undefined}
            onSettingsSectionChange={tab.kind === "settings" ? setSettingsSection : undefined}
          />
          </WindowChromeProvider>
        </TabErrorBoundary>
      </div>
      </BotDetailsContext.Provider>
    </OSWindow>
    </SurfaceChromeContext.Provider>
  );
  return isWorkSurface && !(tab.kind === "chat" && tab.studioRef?.kind === "chat") ? (
    <WorkSurfaceRuntimeProvider active={visible} tabId={tab.id}>{frame}</WorkSurfaceRuntimeProvider>
  ) : frame;
}
