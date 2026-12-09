import { ArrowExpand01, Minus, PanelLeftOpenIcon, PanelLeftCloseIcon, X } from "@renderer/lib/hugeicons";
import {
  createContext,
  type ComponentProps,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { useChatDialogAnchor } from "./chat-dialog-anchor";
import { SURFACE_BASE_BACKGROUND } from "../../design/surface";

export const OS_WINDOW_GESTURE_HEIGHT = 48;
export const OS_WINDOW_SIDEBAR_MIN_WIDTH = 200;
export const OS_WINDOW_SIDEBAR_WIDTH = 280;
export const OS_WINDOW_PANE_TRIGGER_CLASS_NAME = "no-drag pointer-events-auto flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]";
export type OSWindowChromePlacement = "full-width" | "sidebar";
export type OSWindowSafeArea = "pane" | "sidebar";

const OSWindowSafeAreaContext = createContext({
  layout: "pane" as OSWindowSafeArea,
  topInset: 0,
});

interface OSWindowSidebarContextValue {
  available: boolean;
  sidebarId: string;
  sidebarShown: boolean;
  setSidebarShown: (shown: boolean) => void;
}

const OSWindowSidebarContext = createContext<OSWindowSidebarContextValue | null>(null);

/** The window's sidebar visibility, for chrome rendered inside the window. */
export function useOSWindowSidebar(): OSWindowSidebarContextValue | null {
  return useContext(OSWindowSidebarContext);
}

/** Shared trigger for sidebars whose visibility is owned by OSWindow. */
export function OSWindowSidebarTrigger({
  label = "Toggle sidebar",
  className,
  onClick,
  onPointerDown,
  style,
  ...props
}: Omit<ComponentProps<"button">, "children" | "aria-label"> & { label?: string }) {
  const sidebar = useContext(OSWindowSidebarContext);
  if (!sidebar?.available) return null;
  const Icon = sidebar.sidebarShown ? PanelLeftOpenIcon : PanelLeftCloseIcon;

  return (
    <button
      type="button"
      aria-label={label}
      aria-controls={sidebar.sidebarId}
      aria-expanded={sidebar.sidebarShown}
      data-os-window-sidebar-trigger=""
      title={label}
      className={`${OS_WINDOW_PANE_TRIGGER_CLASS_NAME} ${className ?? ""}`}
      style={{ color: "var(--text-secondary)", ...style }}
      onPointerDown={(event) => {
        event.stopPropagation();
        onPointerDown?.(event);
      }}
      onClick={(event) => {
        sidebar.setSidebarShown(!sidebar.sidebarShown);
        onClick?.(event);
      }}
      {...props}
    >
      <Icon size={15} aria-hidden />
    </button>
  );
}

/** Reserves OS chrome space for the matching area of an OS window. */
export function OSWindowSafeView({
  area = "pane",
  className,
  style,
  children,
  ...props
}: ComponentProps<"div"> & { area?: OSWindowSafeArea }) {
  const { layout, topInset } = useContext(OSWindowSafeAreaContext);
  const paddingTop = layout === area && topInset > 0 ? `${topInset}px` : undefined;

  return (
    <div className={className} style={{ paddingTop, ...style }} {...props}>
      {children}
    </div>
  );
}

export function TrafficLights({
  onClose,
  onMinimize,
  onMaximize,
}: {
  onClose: () => void;
  onMinimize: () => void;
  onMaximize: () => void;
}) {
  return (
    <div className="group/traffic no-drag flex items-center gap-1.5">
      <button
        type="button"
        aria-label="Close"
        className="no-drag flex size-3 items-center justify-center rounded-full bg-[#ff5f57] transition-colors hover:brightness-90 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <X aria-hidden="true" size={8} strokeWidth={1.8} className="text-black/0 transition-colors group-hover/traffic:text-black/60 group-focus-within/traffic:text-black/60" />
      </button>
      <button
        type="button"
        aria-label="Minimize"
        className="no-drag flex size-3 items-center justify-center rounded-full bg-[#febc2e] transition-colors hover:brightness-90 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onMinimize();
        }}
      >
        <Minus aria-hidden="true" size={8} strokeWidth={1.8} className="text-black/0 transition-colors group-hover/traffic:text-black/60 group-focus-within/traffic:text-black/60" />
      </button>
      <button
        type="button"
        aria-label="Maximize"
        className="no-drag flex size-3 items-center justify-center rounded-full bg-[#28c840] transition-colors hover:brightness-90 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          onMaximize();
        }}
      >
        <ArrowExpand01 aria-hidden="true" size={8} strokeWidth={1.8} className="text-black/0 transition-colors group-hover/traffic:text-black/60 group-focus-within/traffic:text-black/60" />
      </button>
    </div>
  );
}

function PaneTitle({ title, titleLayout, icon, leftActions, alignedLeftWidth, showSidebarTrigger, sidebarTriggerLabel, windowControls }: {
  title?: ReactNode; titleLayout?: "identity"; icon?: ReactNode; leftActions?: ReactNode;
  alignedLeftWidth: number; showSidebarTrigger: boolean; sidebarTriggerLabel?: string; windowControls: ReactNode;
}) {
  return (
    <div className={`flex min-w-0 items-center justify-start gap-1.5 text-[15px] font-medium ${showSidebarTrigger ? "px-1" : "px-3"}`} style={{ color: "var(--text-primary)" }}>
      {alignedLeftWidth === 0 || titleLayout === "identity" ? (
        <div className="pointer-events-auto flex shrink-0 items-center gap-2">
          {windowControls ? <div className={`w-16 shrink-0 ${alignedLeftWidth > 0 ? "hidden @max-[42rem]/window-chrome:block" : ""}`} aria-hidden="true" /> : null}
          {leftActions}
        </div>
      ) : null}
      {title || showSidebarTrigger ? (
        <div className={`flex min-w-0 flex-1 items-center justify-start text-[15px] font-medium ${showSidebarTrigger ? "gap-1" : "gap-1.5"}`}>
          {showSidebarTrigger ? <OSWindowSidebarTrigger label={sidebarTriggerLabel} /> : null}
          {icon}
          <div data-slot="os-window-title" className="block min-w-0 flex-1 truncate">{title}</div>
        </div>
      ) : null}
    </div>
  );
}

/** Stable pane-aligned toolbar; shares the same parent window container. */
function PaneAlignedChrome({
  title, titleLayout, icon, leftActions, rightActions, chromePlacement,
  alignedLeftWidth, alignedRightWidth, showSidebarTrigger, sidebarTriggerLabel, windowControls, actionsBeforeRightPane,
}: {
  title?: ReactNode;
  titleLayout?: "identity";
  icon?: ReactNode;
  leftActions?: ReactNode;
  rightActions?: ReactNode;
  chromePlacement: OSWindowChromePlacement;
  alignedLeftWidth: number;
  alignedRightWidth: number;
  actionsBeforeRightPane?: boolean;
  showSidebarTrigger: boolean;
  sidebarTriggerLabel?: string;
  windowControls: ReactNode;
}) {
  return (
    <>
      {windowControls ? (
        <div className="pointer-events-none absolute inset-y-0 left-0 z-40 flex items-center px-4">
          <div data-os-window-traffic-lights className="pointer-events-auto z-30 flex shrink-0 items-center">
            {windowControls}
          </div>
        </div>
      ) : null}
      <div
        data-os-window-chrome-placement={chromePlacement}
        data-testid="os-window-chrome-grid"
        className={`pointer-events-none absolute inset-0 z-30 grid ${titleLayout === "identity" ? "@max-[42rem]/window-chrome:[--os-window-leading-width:0px]" : ""}`}
        style={{
          gridTemplateColumns: `${titleLayout === "identity" ? `var(--os-window-leading-width, ${alignedLeftWidth}px)` : `${alignedLeftWidth}px`} minmax(0, 1fr) ${rightActions && !actionsBeforeRightPane ? `minmax(${alignedRightWidth}px, max-content)` : `${alignedRightWidth}px`}`,
        }}
      >
        <div
          className={`flex min-w-0 items-center gap-2 px-3 ${alignedLeftWidth === 0 ? "overflow-visible" : ""}`}
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {alignedLeftWidth > 0 && titleLayout !== "identity" ? <div className="pointer-events-auto ml-auto flex items-center gap-1">{leftActions}</div> : null}
        </div>
        <div className="flex min-w-0 items-center">
          <div className="min-w-0 flex-1">
            <PaneTitle title={title} titleLayout={titleLayout} icon={icon} leftActions={leftActions}
              alignedLeftWidth={alignedLeftWidth} showSidebarTrigger={showSidebarTrigger}
              sidebarTriggerLabel={sidebarTriggerLabel} windowControls={windowControls} />
          </div>
          {actionsBeforeRightPane ? <div data-os-window-actions className="pointer-events-auto flex shrink-0 items-center justify-end px-2">{rightActions}</div> : null}
        </div>
        {actionsBeforeRightPane ? <div data-os-window-inspector-space className="pointer-events-none" /> : <div
          data-os-window-actions
          className={`pointer-events-auto flex min-w-0 items-center justify-end ${rightActions ? "px-1" : ""} ${alignedRightWidth > 0 ? "border-l" : ""}`}
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {rightActions}
        </div>}
      </div>
    </>
  );
}

function CenteredChrome({ title, icon, leftActions, rightActions, chromePlacement, controlsWidth, showSidebarTrigger, sidebarTriggerLabel, windowControls }: {
  title?: ReactNode; icon?: ReactNode; leftActions?: ReactNode; rightActions?: ReactNode;
  chromePlacement: OSWindowChromePlacement; controlsWidth: string;
  showSidebarTrigger: boolean; sidebarTriggerLabel?: string; windowControls: ReactNode;
}) {
  return (
    <>
      <div
        data-os-window-chrome-placement={chromePlacement}
        className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center px-3"
        style={{ width: controlsWidth }}
      >
        {title || showSidebarTrigger ? (
          <>
            <div className="w-28 shrink-0" aria-hidden="true" />
            <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5 text-xs font-medium" style={{ color: "var(--text-primary)" }}>
              {showSidebarTrigger ? <OSWindowSidebarTrigger label={sidebarTriggerLabel} /> : null}
              {icon}
              <span className="min-w-0 truncate">{title}</span>
            </div>
            <div className="w-28" aria-hidden="true" />
          </>
        ) : null}
      </div>
      <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-between px-3">
        <div className="pointer-events-auto flex items-center gap-2">
          {windowControls ? (
            <div data-os-window-traffic-lights className="z-30 flex items-center px-1">
              {windowControls}
            </div>
          ) : null}
          {leftActions}
        </div>
        <div className="pointer-events-auto flex items-center gap-1">{rightActions}</div>
      </div>
    </>
  );
}

export function TopBar({
  title,
  titleLayout,
  icon,
  leftActions,
  rightActions,
  showWindowControls = true,
  chromePlacement = "full-width",
  sidebarWidth = OS_WINDOW_SIDEBAR_WIDTH,
  leftPaneWidth,
  rightPaneWidth,
  actionsBeforeRightPane = false,
  showSidebarTrigger = false,
  sidebarTriggerLabel,
  onClose,
  onMinimize,
  onMaximize,
  onDragStart,
}: {
  title?: ReactNode;
  titleLayout?: "identity";
  icon?: ReactNode;
  leftActions?: ReactNode;
  rightActions?: ReactNode;
  showWindowControls?: boolean;
  chromePlacement?: OSWindowChromePlacement;
  sidebarWidth?: number;
  leftPaneWidth?: number;
  rightPaneWidth?: number;
  actionsBeforeRightPane?: boolean;
  showSidebarTrigger?: boolean;
  sidebarTriggerLabel?: string;
  onClose?: () => void;
  onMinimize?: () => void;
  onMaximize?: () => void;
  onDragStart?: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const sidebar = useContext(OSWindowSidebarContext);
  const controlsWidth = chromePlacement === "sidebar" ? `${sidebarWidth}px` : "100%";
  const paneAligned = leftPaneWidth !== undefined || rightPaneWidth !== undefined;
  const alignedLeftWidth = Math.max(0, showSidebarTrigger && sidebar?.available && !sidebar.sidebarShown ? 0 : leftPaneWidth ?? 0);
  const alignedRightWidth = Math.max(0, rightPaneWidth ?? 0);
  const hasWindowControls = showWindowControls && onClose && onMinimize && onMaximize;
  const windowControls = hasWindowControls ? <TrafficLights onClose={onClose} onMinimize={onMinimize} onMaximize={onMaximize} /> : null;
  const handleDoubleClick = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (target instanceof Element && target.closest("button,[role='button'],input,a")) return;
    onMaximize?.();
  };

  return (
    <div className="@container/window-chrome relative shrink-0" style={{ height: OS_WINDOW_GESTURE_HEIGHT, pointerEvents: "none" }}>
      {onDragStart ? (
        <div
          data-os-window-gesture-layer
          style={actionsBeforeRightPane ? { right: alignedRightWidth } : undefined}
          data-testid="desktop-window-drag-handle"
          className="pointer-events-auto absolute inset-0 z-20"
          onPointerDown={onDragStart}
          onDoubleClick={handleDoubleClick}
        />
      ) : null}
      {paneAligned ? (
        <PaneAlignedChrome title={title} titleLayout={titleLayout} icon={icon}
          leftActions={leftActions} rightActions={rightActions} chromePlacement={chromePlacement}
          alignedLeftWidth={alignedLeftWidth} alignedRightWidth={alignedRightWidth}
          showSidebarTrigger={showSidebarTrigger} sidebarTriggerLabel={sidebarTriggerLabel}
          actionsBeforeRightPane={actionsBeforeRightPane}
          windowControls={windowControls} />
      ) : (
        <CenteredChrome title={title} icon={icon} leftActions={leftActions} rightActions={rightActions}
          chromePlacement={chromePlacement} controlsWidth={controlsWidth}
          showSidebarTrigger={showSidebarTrigger} sidebarTriggerLabel={sidebarTriggerLabel}
          windowControls={windowControls} />
      )}
    </div>
  );
}

/** Shared transparent OS-view frame for every Electron app surface. */
export function OSWindow({
  surfaceId,
  sidebarWidth,
  sidebar,
  topBar,
  header,
  headerHeight = 0,
  frameControls,
  topBarReservesSafeArea = true,
  safeAreaLayout = "pane",
  className,
  style,
  children,
  ...props
}: ComponentProps<"section"> & {
  surfaceId: string;
  sidebarWidth?: number;
  sidebar?: ReactNode;
  topBar?: ReactNode;
  /** A solid header above the sidebar and pane (Studio windows); the body starts below it. */
  header?: ReactNode;
  headerHeight?: number;
  frameControls?: ReactNode;
  topBarReservesSafeArea?: boolean;
  safeAreaLayout?: OSWindowSafeArea;
}) {
  const [sidebarShown, setSidebarShown] = useState(true);
  const mainRef = useRef<HTMLElement | null>(null);
  useChatDialogAnchor(mainRef, style, sidebarShown);
  const sidebarAvailable = Boolean(sidebarWidth);
  const sidebarId = `os-window-sidebar-${surfaceId}`;
  const paneSurface = {
    background: SURFACE_BASE_BACKGROUND,
    "--bg-app": SURFACE_BASE_BACKGROUND,
    "--bg-surface": SURFACE_BASE_BACKGROUND,
    "--bg-raised": SURFACE_BASE_BACKGROUND,
    "--bg-sunken": SURFACE_BASE_BACKGROUND,
  } as CSSProperties;

  const safeArea = {
    layout: safeAreaLayout,
    topInset: topBar && topBarReservesSafeArea ? OS_WINDOW_GESTURE_HEIGHT : 0,
  };

  return (
    <OSWindowSidebarContext.Provider value={{
      available: sidebarAvailable,
      sidebarId,
      sidebarShown,
      setSidebarShown,
    }}>
    <OSWindowSafeAreaContext.Provider value={safeArea}>
    <section
      data-os-window
      data-desktop-surface={surfaceId}
      data-sidebar-shown={sidebarAvailable ? sidebarShown : undefined}
      className={`flex flex-col ${className ?? ""}`}
      style={{ ...paneSurface, ...style }}
      {...props}
    >
      <div data-os-window-clip className="absolute inset-0 overflow-hidden" style={{ borderRadius: "inherit" }}>
      {header ? <div data-os-window-header className="absolute inset-x-0 top-0 z-20">{header}</div> : null}
      <div data-os-window-body className="absolute inset-x-0 bottom-0 flex min-h-0" style={{ top: header ? headerHeight : 0 }}>
        {sidebarWidth ? (
          <aside
            id={sidebarId}
            data-os-window-sidebar
            data-os-window-sidebar-divider
            hidden={!sidebarShown}
            className={`${sidebarShown ? "flex" : "hidden"} shrink-0 flex-col overflow-hidden`}
            style={{
              width: sidebarWidth,
              minWidth: OS_WINDOW_SIDEBAR_MIN_WIDTH,
              maxWidth: OS_WINDOW_SIDEBAR_WIDTH,
              background: "var(--sidebar)",
              color: "var(--sidebar-foreground)",
              borderRight: "1px solid var(--border-default, #F3F2F2)",
            }}
          >
            <OSWindowSafeView area="sidebar" data-os-window-safe-view="sidebar" className="h-full min-h-0 w-full">
              {sidebar}
            </OSWindowSafeView>
          </aside>
        ) : null}
        <main ref={mainRef} data-os-window-main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {safeAreaLayout === "pane" ? (
            <OSWindowSafeView area="pane" data-os-window-safe-view="pane" className="flex min-h-0 flex-1 flex-col">
              {children}
            </OSWindowSafeView>
          ) : children}
        </main>
      </div>
      {topBar ? (
        <div data-os-window-top-bar-overlay className="absolute inset-x-0 top-0 z-20" style={{ pointerEvents: "none" }}>
          {topBar}
        </div>
      ) : null}
      </div>
      {frameControls}
    </section>
    </OSWindowSafeAreaContext.Provider>
    </OSWindowSidebarContext.Provider>
  );
}
