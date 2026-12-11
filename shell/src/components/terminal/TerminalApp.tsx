"use client";
import { terminalTabLaunchFields } from "@matrix-os/ui/terminal-launch";

import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type KeyboardEvent, type SetStateAction } from "react";
import { getAllPaneIds, type TerminalCompatMode } from "@/stores/terminal-store";
import { dispatchTerminalPaneAction } from "./terminal-pane-actions";
import { PaneGrid } from "./PaneGrid";
import { WebStudioTerminalLayout } from "./WebStudioTerminalLayout";
import { useTheme } from "@/hooks/useTheme";
import { useThemeStyle } from "../window/useThemeStyle";
import { applyTerminalDesignTheme, resolveTerminalDesign } from "./terminal-design";
import { TerminalDesignTabStrip } from "./TerminalDesignTabStrip";
import { getGatewayUrl } from "@/lib/gateway";
import { isTerminalDebugEnabled } from "@/lib/terminal-debug";
import {
  drainTerminalLaunchQueue,
  releaseTerminalLaunchTarget,
  requeueFailedTerminalLaunch,
  TERMINAL_LAUNCH_EVENT,
} from "@/lib/terminal-launch";
import {
  drainExistingTerminalSessionQueueWithRetry,
  enqueueExistingTerminalRef,
  hasQueuedExistingTerminalSession,
  terminalRefDisplayName,
  PROVIDER_TERMINAL_SESSION_EVENT,
} from "@/lib/provider-terminal-session";
import { useTerminalSettings, type TerminalThemeId } from "@/stores/terminal-settings";
import { isShellThemeId } from "@/stores/terminal-defaults";
import { getTerminalThemePreset } from "./terminal-themes";
import { getTerminalAppChromeCssVars, getTerminalAppChromeTheme, getTerminalAppThemeOption } from "./terminal-app-chrome-theme";
import { TerminalAppContext, type CreateShellSessionTabOptions, type TerminalWindowControls } from "./TerminalAppContext";
import { TerminalEmbeddedToolbar, TerminalWorkspaceChrome } from "./TerminalChrome";
import { MobileCommandComposer, MobileTerminalActions } from "./MobileTerminalControls";
import { DEFAULT_TERMINAL_SIDEBAR_WIDTH, LocalTerminalSidebar } from "./TerminalSidebar";
import { TerminalKeyBar } from "./TerminalKeyBar";
import { isCanonicalShellSessionId, parseTerminalRefKey, terminalRefKey } from "./terminal-session-id";
import type { TerminalWorkspace } from "@matrix-os/contracts";
import { TERMINAL_INPUT_EVENT, type TerminalInputEventDetail } from "./terminal-input-event";
import { MOBILE_TERMINAL_INPUT_ACTIVE_EVENT, type MobileTerminalInputActiveDetail } from "./mobile-terminal-events";
import {
  DEFAULT_CWD,
  applyCompatModeToTabs,
  compatModeForShellSession,
  getCanonicalShellSessionIds,
  getFirstPaneId,
  getFocusedSessionId,
  getPaneIdsForSession,
  getSessionIds,
  genId,
  hasPaneId,
  layoutUsesOnlyCanonicalShellSessions,
  mergeTerminalLayouts,
  removeSessionFromPaneTree,
  renameSessionInTree,
  setPaneSessionId,
  splitPaneWithPane,
  terminalSessionName,
  type Tab,
  type TerminalLayout,
} from "./terminal-layout";
import { formatShellDisplayName } from "./TerminalSidebarItems";
import { parkEphemeralTerminal, reclaimEphemeralTerminal } from "./parked-ephemeral-terminals";
import { useWindowManager } from "@/hooks/useWindowManager";
import { TERMINAL_UI_FONT_FAMILY } from "./terminal-typography";
import { DesktopTerminalEmptyState, DesktopTerminalSessionHeader } from "./DesktopTerminalWorkspace";
import { findEndedHerdrRefs, isHerdrRefKey } from "./herdr-shell-session";
import { useDesktopTerminalSessionState } from "./useDesktopTerminalSessionState";
import { useTerminalSessionCreate } from "./useTerminalSessionCreate";
import { ShellSharedTerminal } from "./ShellSharedTerminal";
import { useTerminalAddressOpen } from "./terminal-address-links";
import { TerminalAddressHoverLayer } from "./TerminalAddressHoverLayer";
import { TerminalQuickSearch } from "./TerminalQuickSearch";
import { requestTerminalLineReveal } from "./terminal-line-reveal";
import { TerminalAccountAppearanceSync } from "./TerminalAccountAppearance";
import type { TerminalPaneOwnership } from "./terminal-pane-types";
import { useStudioClientPanes } from "./studio-client-panes";
import { usePublishPaneSnapshot } from "./studio-pane-snapshot";
import { StudioClientPaneActionsContext } from "./studio-pane-chrome";

export { TERMINAL_INPUT_EVENT };
export type { TerminalInputEventDetail };

const MAX_UNMOUNTED_LAYOUT_SAVE_RETRIES = 3;

function dispatchPaneInput(paneId: string | null, data: string): void {
  if (!paneId) return;
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<TerminalInputEventDetail>(TERMINAL_INPUT_EVENT, {
      detail: { paneId, data, action: "input" },
    }),
  );
}

interface ShellSessionSummary {
  name: string;
  workspaceId: string;
  tabId: string;
  revision: number;
  cwd: string;
  status: string;
  projectId?: string;
}

// In-flight dedupe for the sessions list: the mount bootstrap needs the same
// /api/terminal/workspaces payload as the ensure step that follows it, so both
// join one fetch instead of paying two serial roundtrips. Keyed by gateway
// URL so navigating between machines (/vm/A -> /vm/B) never joins a fetch
// started for the previous machine.
let shellSessionsListInflight: { key: string; promise: Promise<ShellSessionSummary[] | null> } | null = null;

function listShellSessions(): Promise<ShellSessionSummary[] | null> {
  const key = getGatewayUrl();
  if (shellSessionsListInflight?.key === key) {
    return shellSessionsListInflight.promise;
  }
  const promise = (async () => {
    try {
      const res = await fetch(`${key}/api/terminal/workspaces`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const data = await res.json() as { workspaces?: TerminalWorkspace[] };
      if (!Array.isArray(data.workspaces)) return [];
      return data.workspaces.flatMap((workspace) => workspace.tabs.map((tab) => ({
        name: terminalRefKey({ workspaceId: workspace.id, tabId: tab.id }),
        workspaceId: workspace.id,
        tabId: tab.id,
        revision: tab.revision,
        cwd: tab.cwd,
        status: tab.status,
        ...(workspace.scope === "project" ? { projectId: workspace.projectId } : {}),
      })));
    } catch (err: unknown) {
      console.warn("Failed to list shell sessions:", err instanceof Error ? err.message : String(err));
      return null;
    }
  })();
  shellSessionsListInflight = { key, promise };
  return promise.finally(() => {
    if (shellSessionsListInflight?.promise === promise) {
      shellSessionsListInflight = null;
    }
  });
}

async function getFirstOrderedShellSessionName(): Promise<string | null> {
  const sessions = await listShellSessions();
  if (!sessions) {
    return null;
  }
  for (const session of sessions) {
    if (typeof session.name === "string" && isCanonicalShellSessionId(session.name) && session.status !== "exited") {
      return session.name;
    }
  }
  const workspace = await ensureWorkspaceForCwd(DEFAULT_CWD);
  if (!workspace) return null;
  const existing = workspace.tabs.find((tab) => tab.status !== "exited" && tab.status !== "failed");
  if (existing) return terminalRefKey({ workspaceId: workspace.id, tabId: existing.id });
  const response = await fetch(`${getGatewayUrl()}/api/terminal/workspaces/${workspace.id}/tabs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Terminal", cwd: DEFAULT_CWD }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const payload = await response.json() as { tab?: { id?: unknown } };
  return typeof payload.tab?.id === "string"
    ? terminalRefKey({ workspaceId: workspace.id, tabId: payload.tab.id })
    : null;
}

async function destroyTerminalTab(sessionId: string): Promise<boolean> {
  const ref = parseTerminalRefKey(sessionId);
  if (!ref) return false;
  try {
    const response = await fetch(
      `${getGatewayUrl()}/api/terminal/workspaces/${encodeURIComponent(ref.workspaceId)}/tabs/${encodeURIComponent(ref.tabId)}`,
      {
        method: "DELETE",
        keepalive: true,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) console.warn("Failed to delete ephemeral terminal tab:", response.status);
    return response.ok;
  } catch (error: unknown) {
    console.warn("Failed to delete ephemeral terminal tab:", error instanceof Error ? error.message : String(error));
    return false;
  }
}

function destroyTerminalTabs(sessionIds: string[]): void {
  const seenRefs: Record<string, true> = Object.create(null) as Record<string, true>;
  for (const sessionId of sessionIds) {
    if (seenRefs[sessionId]) continue;
    seenRefs[sessionId] = true;
    void destroyTerminalTab(sessionId);
  }
}

async function ensureWorkspaceForCwd(cwd: string): Promise<TerminalWorkspace | null> {
  let projectId: string | undefined;
  const slug = cwd.split("/").filter(Boolean)[1];
  if (cwd.startsWith("projects/") && slug) {
    try {
      const projectsResponse = await fetch(`${getGatewayUrl()}/api/projects?root=projects`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (projectsResponse.ok) {
        const projects = await projectsResponse.json() as { projects?: Array<{ id?: unknown; slug?: unknown }> };
        const project = projects.projects?.find((candidate) => candidate.slug === slug);
        if (typeof project?.id === "string") projectId = project.id;
      }
    } catch (error) {
      console.warn("Failed to resolve terminal project workspace:", error);
    }
  }
  const response = await fetch(`${getGatewayUrl()}/api/terminal/workspaces/ensure`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(projectId ? { projectId } : {}),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return null;
  const payload = await response.json() as { workspace?: TerminalWorkspace };
  return payload.workspace ?? null;
}

let globalShellThemePreferenceLoadStarted = false;

function loadGlobalShellThemePreference(setThemeId: (themeId: TerminalThemeId) => void): void {
  if (typeof fetch !== "function") {
    return;
  }
  if (globalShellThemePreferenceLoadStarted) {
    return;
  }
  globalShellThemePreferenceLoadStarted = true;
  void fetch(`${getGatewayUrl()}/api/terminal/preferences`, {
    signal: AbortSignal.timeout(10_000),
  })
    .then((res) => res.ok ? res.json() : null)
    .then((data: unknown) => {
      if (!data || typeof data !== "object" || !("preferences" in data)) {
        return;
      }
      const next = (data as { preferences?: { shellThemeId?: unknown } }).preferences?.shellThemeId;
      if (isShellThemeId(next)) {
        setThemeId(next);
      }
    })
    .catch((err: unknown) => {
      globalShellThemePreferenceLoadStarted = false;
      console.warn("Failed to load shell theme preferences:", err instanceof Error ? err.message : err);
    });
}

function terminalAppDebug(event: string, details: Record<string, unknown>): void {
  if (!isTerminalDebugEnabled()) {
    return;
  }
  console.info("[terminal-debug][app]", event, details);
}

interface TerminalAppProps {
  initialCommand?: string;
  initialLabel?: string;
  initialClaudeMode?: boolean;
  initialSessionId?: string;
  launchTargetId?: string;
  mobile?: boolean;
  /** Watch the existing terminal until the viewer explicitly takes control. */
  ownership?: TerminalPaneOwnership;
  windowControls?: TerminalWindowControls;
  /**
   * Render without the terminal's own dark title bar (traffic lights +
   * breadcrumb), because the host window already supplies a generic window.
   * Desktop terminal chrome is intentionally suppressed; mobile keeps a small
   * drawer toggle bar for usability.
   */
  embeddedChrome?: boolean;
  /**
   * CSS transform scale applied to the canvas ancestor. Forwarded to each
   * TerminalPane so its pointer-event correction can unscale xterm's
   * mouse-to-cell mapping. Defaults to 1 (no correction needed).
   */
  canvasZoom?: number;
  /**
   * Keep Terminal app state mounted while releasing pane resources such as
   * canonical-sizing WebSockets. Canvas uses this while a window is minimized.
   */
  suspended?: boolean;
  /** Use the native Desktop session workspace inside a web OS window. */
  desktopParity?: boolean;
  /** Studio lists terminals in its own sidebar (Figma 3b.1), so the Terminal's session list stays hidden there. */
  sessionList?: boolean;
  /** Stable owner ID for this ordinary Terminal window's independent layout. */
  layoutId?: string;
  /** Setup/login terminals never read or write durable window layouts. */
  persistence?: "durable" | "ephemeral";
  /** Render an authorized remote collaboration session inside native Terminal chrome. */
  sharedScopeId?: string | null;
}

export function TerminalApp(props: TerminalAppProps = {}) {
  if (props.sharedScopeId) {
    return <div className="flex h-full w-full flex-col bg-[#101218] text-[#e4e4e7]" role="application" aria-label="Terminal">
      <ShellSharedTerminal scopeId={props.sharedScopeId} />
    </div>;
  }
  return <LocalTerminalApp {...props} />;
}

// react-doctor-disable-next-line react-doctor/no-giant-component, react-doctor/no-high-complexity-react-function, react-doctor/prefer-useReducer -- no-giant-component/no-high-complexity-react-function: cohesive core terminal shell component whose extraction is tracked separately; splitting it during a retry-idempotency fix would be broad and behavior-changing. prefer-useReducer: the 6 useState fields are independent, not one related cluster: tabs/activeTabId/focusedPaneId are mutated through many distinct code paths (split, close, rename, reorder, session-attach) using nested functional updaters that read prev and call sibling setters, while sidebarOpen/sidebarSelectedPath are sidebar UI and initialized is a one-time bootstrap gate; a single reducer would not be a mechanical, behavior-identical change.
function LocalTerminalApp({ initialCommand, initialLabel, initialClaudeMode = false, initialSessionId, launchTargetId, mobile = false, ownership, windowControls, embeddedChrome = false, canvasZoom = 1, suspended = false, desktopParity = false, sessionList = true, layoutId, persistence = "durable" }: TerminalAppProps = {}) {
  const theme = useTheme();
  const themeId = useTerminalSettings((s) => s.themeId);
  const setThemeId = useTerminalSettings((s) => s.setThemeId);
  const appThemeId = useTerminalSettings((s) => s.appThemeId);
  const appThemeOption = getTerminalAppThemeOption(appThemeId);
  const appChromeTheme = getTerminalAppChromeTheme(appThemeOption.id);
  const appChromeCssVars = getTerminalAppChromeCssVars(appChromeTheme);

  // OS-design-native terminal interior: winxp/win11/macos-glass restyle the
  // tab strip and content tokens; flat/neumorphic stay on the default chrome.
  const terminalDesign = resolveTerminalDesign(useThemeStyle());
  // Per-instance suffix for the tab/panel ARIA ids: multiple terminal windows
  // under an OS design must not emit duplicate DOM ids or cross-wire controls.
  const tabStripInstanceId = useId().replace(/:/g, "");
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity for effect dep: designTheme flows through PaneGrid into TerminalPane's xterm options-sync effect deps; a fresh object each render would re-apply the terminal appearance on every render
  const designTheme = useMemo(() => applyTerminalDesignTheme(theme, terminalDesign), [theme, terminalDesign]);

  // Keep terminal content aligned with the active shell theme. App chrome is
  // intentionally terminal-scoped and uses the separate app theme below.
  const terminalPreset = themeId === "system" ? null : getTerminalThemePreset(themeId);
  const terminalContentBackground =
    themeId === "system"
      ? (designTheme.colors.background || "var(--background)")
      : terminalPreset?.background ?? "var(--background)";
  const terminalChromeBackground = appChromeTheme.chromeBackground;
  const terminalChromeForeground = appChromeTheme.chromeForeground;
  const terminalChromeAccent = mobile ? "var(--terminal-mobile-primary-bg)" : appChromeTheme.chromeAccent;

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState("");
  const [focusedPaneId, setFocusedPaneId] = useState<string | null>(null);
  const [focusRequestId, setFocusRequestId] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_TERMINAL_SIDEBAR_WIDTH);
  const [sidebarSelectedPath, setSidebarSelectedPath] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [mobileInputActive, setMobileInputActive] = useState(false);
  const [desktopSessionState, handleDesktopSessionStateChange] = useDesktopTerminalSessionState();
  const [unavailableSessionIds, setUnavailableSessionIds] = useState<string[]>([]);

  // Sidebar option A slice 2: the Studio sidebar shows this window's split tabs with their panes (read-only copy).
  usePublishPaneSnapshot(launchTargetId ?? tabStripInstanceId, tabs, activeTabId, focusedPaneId);
  const containerRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<Tab[]>(tabs);
  // react-doctor-disable-next-line react-hooks-js/refs -- latest-value mirror of `tabs`, read synchronously inside stable callbacks/effects that must not re-subscribe when tabs change; writing in render keeps the mirror current
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  // react-doctor-disable-next-line react-hooks-js/refs -- latest-value mirror of `activeTabId`, read synchronously inside stable callbacks/effects that must not re-subscribe when the active tab changes
  activeTabIdRef.current = activeTabId;
  const initialMobileRef = useRef(mobile);
  const sidebarOpenRef = useRef(sidebarOpen);
  // react-doctor-disable-next-line react-hooks-js/refs -- latest-value mirror of `sidebarOpen`, read synchronously inside the layout-persistence callback that must not re-subscribe when the sidebar toggles
  sidebarOpenRef.current = sidebarOpen;
  const mountedRef = useRef(false);
  const providerDrainInflightRef = useRef<Promise<void> | null>(null);
  const providerDrainRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPaneSessionsRef = useRef<Map<string, string> | null>(null);
  if (pendingPaneSessionsRef.current === null) pendingPaneSessionsRef.current = new Map();
  const closingPaneIdsRef = useRef<Set<string> | null>(null);
  if (closingPaneIdsRef.current === null) closingPaneIdsRef.current = new Set();
  const layoutSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const terminalLayoutHydratedRef = useRef(false);
  const terminalLayoutDirtyRef = useRef(false);
  const terminalLayoutChangeVersionRef = useRef(0);
  const terminalLayoutRevisionRef = useRef(0);
  const terminalLayoutBaseRef = useRef<TerminalLayout | null>(null);
  const terminalLayoutSkipNextDirtyRef = useRef(false);
  const terminalLayoutRetryAttemptRef = useRef(0);
  const terminalLayoutUnmountedRetryCountRef = useRef(0);
  const markTerminalLayoutDirty = () => {
    terminalLayoutDirtyRef.current = true;
    terminalLayoutChangeVersionRef.current += 1;
  };
  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity for effect dep: `log` is consumed in the dependency array of the tabs-changed useEffect below; removing the memo would re-create it every render and re-run that effect.
  const log = useCallback((event: string, details: Record<string, unknown> = {}) => {
    terminalAppDebug(event, {
      activeTabId: activeTabIdRef.current,
      focusedPaneId,
      tabIds: tabsRef.current.map((tab) => tab.id),
      ...details,
    });
  }, [focusedPaneId]);

  const mobileTerminalInputId = launchTargetId ?? "mobile-terminal";

  useEffect(() => {
    if (!mobile) return;
    const detail: MobileTerminalInputActiveDetail = {
      active: mobileInputActive,
      terminalId: mobileTerminalInputId,
    };
    window.dispatchEvent(new CustomEvent(MOBILE_TERMINAL_INPUT_ACTIVE_EVENT, { detail }));
  }, [mobile, mobileInputActive, mobileTerminalInputId]);

  useEffect(() => {
    if (!mobile) return;
    return () => {
      window.dispatchEvent(new CustomEvent(MOBILE_TERMINAL_INPUT_ACTIVE_EVENT, {
        detail: { active: false, terminalId: mobileTerminalInputId } satisfies MobileTerminalInputActiveDetail,
      }));
    };
  }, [mobile, mobileTerminalInputId]);

  const persistLayoutNow = async (): Promise<boolean> => {
    if (persistence === "ephemeral") return true;
    const changeVersion = terminalLayoutChangeVersionRef.current;
    const layout: TerminalLayout = {
      tabs: tabsRef.current,
      activeTabId: activeTabIdRef.current,
      ...(initialMobileRef.current ? {} : { sidebarOpen: sidebarOpenRef.current }),
    };

    const endpoint = layoutId
      ? `${getGatewayUrl()}/api/terminal/window-layouts/${encodeURIComponent(layoutId)}`
      : `${getGatewayUrl()}/api/terminal/layout`;
    try {
      const res = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(layoutId
          ? { baseRevision: terminalLayoutRevisionRef.current, layout }
          : layout),
        keepalive: true,
        signal: AbortSignal.timeout(10_000),
      });
      if (layoutId && res.status === 409) {
        const currentRes = await fetch(endpoint, {
          signal: AbortSignal.timeout(10_000),
        });
        if (!currentRes.ok) {
          console.warn("Failed to reload terminal layout after conflict:", currentRes.status);
          return false;
        }
        const current = await currentRes.json() as {
          revision?: unknown;
          layout?: TerminalLayout;
        };
        if (typeof current.revision !== "number" || !current.layout) {
          console.warn("Failed to reload terminal layout after conflict: invalid response");
          return false;
        }
        const merged = mergeTerminalLayouts(
          terminalLayoutBaseRef.current ?? current.layout,
          layout,
          current.layout,
        );
        const retryRes = await fetch(endpoint, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision: current.revision, layout: merged }),
          keepalive: true,
          signal: AbortSignal.timeout(10_000),
        });
        if (!retryRes.ok) {
          console.warn("Failed to save rebased terminal layout:", retryRes.status);
          return false;
        }
        const saved = await retryRes.json() as { revision?: unknown; layout?: TerminalLayout };
        if (typeof saved.revision !== "number") {
          console.warn("Failed to save rebased terminal layout: invalid response");
          return false;
        }
        terminalLayoutRevisionRef.current = saved.revision;
        const persistedLayout = saved.layout ?? merged;
        terminalLayoutBaseRef.current = persistedLayout;
        const changedDuringSave = terminalLayoutChangeVersionRef.current !== changeVersion;
        const latestLayout: TerminalLayout = {
          tabs: tabsRef.current,
          activeTabId: activeTabIdRef.current,
          ...(initialMobileRef.current ? {} : { sidebarOpen: sidebarOpenRef.current }),
        };
        const layoutToAdopt = changedDuringSave
          ? mergeTerminalLayouts(layout, latestLayout, persistedLayout)
          : persistedLayout;
        if (mountedRef.current && JSON.stringify(layoutToAdopt) !== JSON.stringify(latestLayout)) {
          const nextTabs = layoutToAdopt.tabs ?? [];
          const nextActiveTabId = nextTabs.some((tab) => tab.id === layoutToAdopt.activeTabId)
            ? layoutToAdopt.activeTabId ?? ""
            : nextTabs[0]?.id ?? "";
          terminalLayoutSkipNextDirtyRef.current = !changedDuringSave;
          setTabs(applyCompatModeToTabs(nextTabs));
          setActiveTabId(nextActiveTabId);
          if (!initialMobileRef.current) setSidebarOpen(layoutToAdopt.sidebarOpen ?? true);
        }
        return true;
      }
      if (!res.ok) {
        console.warn("Failed to save terminal layout:", res.status);
        return false;
      }
      if (layoutId) {
        const saved = await res.json() as { revision?: unknown; layout?: TerminalLayout };
        if (typeof saved.revision === "number") {
          terminalLayoutRevisionRef.current = saved.revision;
          terminalLayoutBaseRef.current = saved.layout ?? layout;
        }
      }
      return true;
    } catch (err: unknown) {
      console.warn("Failed to save terminal layout:", err instanceof Error ? err.message : err);
      return false;
    }
  };

  const markPanesClosing = (paneIds: string[]) => {
    for (const paneId of paneIds) {
      closingPaneIdsRef.current!.add(paneId);
    }
    setTimeout(() => {
      for (const paneId of paneIds) {
        closingPaneIdsRef.current!.delete(paneId);
      }
    }, 0);
  };

  useEffect(() => {
    mountedRef.current = true;
    terminalLayoutUnmountedRetryCountRef.current = 0;
    return () => {
      mountedRef.current = false;
      if (persistence === "ephemeral") {
        const sessionIds = tabsRef.current.flatMap((tab) => getSessionIds(tab.paneTree));
        // A view switch unmounts the Terminal while its window stays open: park instead of ending setup.
        if (launchTargetId && sessionIds.length > 0 && useWindowManager.getState().windows.some((w) => w.id === launchTargetId)) {
          parkEphemeralTerminal(launchTargetId, { tabs: tabsRef.current, activeTabId: activeTabIdRef.current }, () => destroyTerminalTabs(sessionIds));
          return;
        }
        destroyTerminalTabs(sessionIds);
        return;
      }
      if (!terminalLayoutDirtyRef.current) return;
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
        layoutSaveTimerRef.current = null;
      }
      const changeVersion = terminalLayoutChangeVersionRef.current;
      terminalLayoutUnmountedRetryCountRef.current = 0;
      void persistLayoutNow().then((saved) => settleLayoutSave(saved, changeVersion));
    };
    // react-doctor-disable-next-line react-doctor/exhaustive-deps -- persistence is a mount-time window policy; persistLayoutNow and settleLayoutSave read the latest layout exclusively through refs, and re-subscribing this cleanup would flush during ordinary renders. A bounded retry continuation survives unmount so transient final-save failures get a limited recovery window.
  }, [persistence]);

  useEffect(() => {
    loadGlobalShellThemePreference(setThemeId);
  }, [setThemeId]);

  const requestPaneFocus = (paneId: string | null) => {
    setFocusedPaneId(paneId);
    if (paneId) setFocusRequestId((current) => current + 1);
  };

  const activateTab = (tabId: string) => {
    const tab = tabsRef.current.find((candidate) => candidate.id === tabId);
    if (!tab) return;
    setActiveTabId(tabId);
    setFocusedPaneId((current) => (
      current && hasPaneId(tab.paneTree, current) ? current : getFirstPaneId(tab.paneTree)
    ));
    setFocusRequestId((current) => current + 1);
  };

  // Address links (spec 2772 C1): focus the pane already showing that terminal, else attach a new tab to it.
  // Only the Terminal app whose window holds the clicked link sees the event.
  // ⌘Enter opens beside the focused pane; "open at line" scrolls once the text shows.
  useTerminalAddressOpen(containerRef, ({ sessionId, entry, split, revealLine }) => {
    const showing = tabsRef.current.find((tab) => getPaneIdsForSession(tab.paneTree, sessionId).length > 0);
    const active = tabsRef.current.find((tab) => tab.id === activeTabIdRef.current);
    if (showing) {
      setActiveTabId(showing.id);
      requestPaneFocus(getPaneIdsForSession(showing.paneTree, sessionId)[0] ?? getFirstPaneId(showing.paneTree));
    } else if (split && active) {
      const beside = focusedPaneId && hasPaneId(active.paneTree, focusedPaneId) ? focusedPaneId : getFirstPaneId(active.paneTree);
      const pane = { type: "pane" as const, id: genId(), cwd: entry.cwd, sessionId, compatMode: compatModeForShellSession(sessionId) };
      const nextTabs = tabsRef.current.map((tab) => (tab.id === active.id
        ? { ...tab, paneTree: splitPaneWithPane(tab.paneTree, beside, "horizontal", pane) }
        : tab));
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      requestPaneFocus(pane.id);
    } else addTab(entry.cwd, entry.name, false, undefined, sessionId);
    if (revealLine) requestTerminalLineReveal(sessionId, revealLine);
  });

  const addTab = (cwd: string, label?: string, claude?: boolean, startupCommand?: string, sessionId?: string) => {
    const id = genId();
    const paneId = genId();
    const basename = cwd.split("/").filter(Boolean).pop() ?? "~";
    const tab: Tab = {
      id,
      label: label ?? basename,
      ...(claude ? { agent: "claude" as const } : startupCommand === "codex" ? { agent: "codex" as const } : {}),
      paneTree: {
        type: "pane",
        id: paneId,
        cwd,
        claudeMode: claude,
        startupCommand,
        sessionId,
        compatMode: compatModeForShellSession(sessionId) ?? (startupCommand === "codex" ? "codex-tui" : undefined),
      },
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(id);
    requestPaneFocus(paneId);
    return id;
  };

  const addSessionTab = (
    label: string,
    sessionId: string,
    cwd = DEFAULT_CWD,
    options: { agent?: CreateShellSessionTabOptions["agent"]; compatMode?: TerminalCompatMode; legacyCompat?: boolean } = {},
  ) => {
    const id = genId();
    const paneId = genId();
    const tab: Tab = {
      id,
      label,
      ...(options.agent ? { agent: options.agent } : {}),
      paneTree: {
        type: "pane",
        id: paneId,
        cwd,
        sessionId,
        compatMode: options.compatMode ?? (options.legacyCompat === false ? undefined : compatModeForShellSession(sessionId)),
      },
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(id);
    requestPaneFocus(paneId);
    return id;
  };

  const createShellSessionTab = async (
    label: string,
    cwd = DEFAULT_CWD,
    options: CreateShellSessionTabOptions & { preserveOnLateUnmount?: boolean } = {},
  ) => {
    const requestedCwd = cwd === "~" ? "" : cwd;
    try {
      const workspace = await ensureWorkspaceForCwd(requestedCwd);
      if (!workspace) return null;
      // Clashes are checked against the names this computer's workspace and this Terminal's tabs already show.
      const name = terminalSessionName(label, requestedCwd, [
        ...workspace.tabs.map((tab) => tab.name),
        ...tabsRef.current.map((tab) => tab.label),
      ]);
      const res = await fetch(`${getGatewayUrl()}/api/terminal/workspaces/${workspace.id}/tabs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tabId: options.tabId,
          name,
          cwd: requestedCwd,
          ...terminalTabLaunchFields(options),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return null;
      const data = await res.json() as { tab?: { id?: unknown } };
      if (typeof data.tab?.id !== "string") return null;
      const terminalKey = terminalRefKey({ workspaceId: workspace.id, tabId: data.tab.id });
      if (!mountedRef.current) {
        if (options.preserveOnLateUnmount) {
          // This tab may already be executing a queued command. Hand off the
          // exact live ref so another terminal surface adopts it without
          // deleting its output or retrying side effects.
          return enqueueExistingTerminalRef(terminalKey) ? terminalKey : null;
        }
        const removed = await destroyTerminalTab(terminalKey);
        if (removed) {
          return terminalKey;
        }
        // Preserve a failed cleanup as an exact canonical handoff. The next
        // terminal surface attaches the already-running command instead of
        // duplicating it or relying on an ephemeral mount to load inventory.
        return enqueueExistingTerminalRef(terminalKey) ? terminalKey : null;
      }
      addSessionTab(name, terminalKey, requestedCwd, {
        ...(options.agent ? { agent: options.agent } : {}),
        compatMode: options.compatMode,
        legacyCompat: false,
      });
      return terminalKey;
    } catch (err: unknown) {
      console.warn("Failed to create terminal tab:", err instanceof Error ? err.message : String(err));
      return null;
    }
  };

  const backgroundShellSession = (sessionId: string) => {
    const next = tabs.filter((tab) => !getSessionIds(tab.paneTree).includes(sessionId));
    const nextActiveTabId = next.some((tab) => tab.id === activeTabId) ? activeTabId : next[0]?.id ?? "";
    const nextFocusedPaneId =
      focusedPaneId && next.some((tab) => hasPaneId(tab.paneTree, focusedPaneId))
        ? focusedPaneId
        : next[0]
          ? getFirstPaneId(next[0].paneTree)
          : null;

    setTabs(next);
    setActiveTabId(nextActiveTabId);
    setFocusedPaneId(nextFocusedPaneId);
  };

  const removeDeletedShellSessionFromLayout = (sessionId: string) => {
    const paneIds = tabsRef.current.flatMap((tab) => getPaneIdsForSession(tab.paneTree, sessionId));
    if (paneIds.length === 0) {
      return;
    }
    markPanesClosing(paneIds);
    setTabs((prev) => {
      const next = prev
        .map((tab) => {
          const paneTree = removeSessionFromPaneTree(tab.paneTree, sessionId);
          return paneTree ? { ...tab, paneTree } : null;
        })
        .filter((tab): tab is Tab => tab !== null);
      tabsRef.current = next;
      setActiveTabId((current) => next.some((tab) => tab.id === current) ? current : next[0]?.id ?? "");
      setFocusedPaneId((current) => {
        if (current && next.some((tab) => hasPaneId(tab.paneTree, current))) {
          return current;
        }
        return next[0] ? getFirstPaneId(next[0].paneTree) : null;
      });
      return next;
    });
  };

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one-time mount bootstrap that loads the saved terminal layout from the gateway; the fetch is AbortSignal-guarded and every state write is gated behind a `cancelled` flag cleared in cleanup, so this is an intentional mount-driven load, not render data
  useEffect(() => {
    let cancelled = false;

    async function initLayout() {
      if (initialCommand) {
        await createShellSessionTab(initialLabel ?? "Terminal", DEFAULT_CWD, {
          cmd: initialCommand,
          agent: initialClaudeMode ? "claude" : initialCommand === "codex" ? "codex" : undefined,
          compatMode: initialCommand === "codex" ? "codex-tui" : undefined,
        });
        if (!cancelled) setInitialized(true);
        return;
      }

      if (initialSessionId) {
        addTab(DEFAULT_CWD, "Canvas Terminal", false, undefined, initialSessionId);
        if (!cancelled) setInitialized(true);
        return;
      }

      if (persistence === "ephemeral") {
        const parked = launchTargetId ? reclaimEphemeralTerminal(launchTargetId) : null;
        if (parked && !cancelled) {
          const nextActiveTab = parked.tabs.find((tab) => tab.id === parked.activeTabId) ?? parked.tabs[0];
          setTabs(parked.tabs);
          setActiveTabId(nextActiveTab?.id ?? null);
          requestPaneFocus(nextActiveTab ? getFirstPaneId(nextActiveTab.paneTree) : null);
        }
        if (!cancelled) setInitialized(true);
        return;
      }

      try {
        // Warm the sessions list in parallel with the layout fetch — the
        // ensure step below joins the same in-flight request instead of
        // paying a second serial roundtrip before the terminal can open.
        const sessionsPromise = listShellSessions();
        const endpoint = layoutId
          ? `${getGatewayUrl()}/api/terminal/window-layouts/${encodeURIComponent(layoutId)}`
          : `${getGatewayUrl()}/api/terminal/layout`;
        const res = await fetch(endpoint, {
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const response = await res.json() as TerminalLayout | {
            revision?: unknown;
            layout?: TerminalLayout;
          };
          const data = layoutId && "layout" in response && response.layout
            ? response.layout
            : response as TerminalLayout;
          if (layoutId && "revision" in response && typeof response.revision === "number") {
            terminalLayoutRevisionRef.current = response.revision;
            terminalLayoutBaseRef.current = data;
          }
          if (!cancelled && Array.isArray(data.tabs) && data.tabs.length > 0) {
            if (layoutUsesOnlyCanonicalShellSessions(data)) {
              const savedIds = getCanonicalShellSessionIds(data);
              // Herdr refs are judged by the Herdr list: workspace lists never include them.
              const [sessions, endedHerdrList] = await Promise.all([sessionsPromise, findEndedHerdrRefs(savedIds)]);
              const endedHerdrIds = new Set(endedHerdrList);
              if (cancelled) return;
              if (sessions) {
                const activeNames = new Set(sessions.flatMap((session) => (
                  typeof session.name === "string" && session.status !== "exited"
                    ? [session.name]
                    : []
                )));
                setUnavailableSessionIds(savedIds.filter((name) => (
                  isHerdrRefKey(name) ? endedHerdrIds.has(name) : !activeNames.has(name)
                )));
              } else if (endedHerdrList.length > 0) {
                setUnavailableSessionIds(endedHerdrList);
              }
              const nextActiveTabId = data.activeTabId ?? data.tabs[0].id;
              const nextActiveTab = data.tabs.find((tab) => tab.id === nextActiveTabId) ?? data.tabs[0];
              setTabs(applyCompatModeToTabs(data.tabs));
              setActiveTabId(nextActiveTabId);
              setSidebarOpen(initialMobileRef.current ? false : data.sidebarOpen ?? true);
              requestPaneFocus(nextActiveTab ? getFirstPaneId(nextActiveTab.paneTree) : null);
              setInitialized(true);
              return;
            }

            const sessionName = await getFirstOrderedShellSessionName();
            if (!cancelled) {
              if (sessionName) {
                addSessionTab(formatShellDisplayName(sessionName), sessionName);
              }
              setInitialized(true);
            }
            return;
          }
        }
      } catch (err: unknown) {
        console.warn("Failed to load terminal layout:", err instanceof Error ? err.message : err);
      }

      if (!cancelled) {
        const sessionName = await getFirstOrderedShellSessionName();
        if (!cancelled) {
          if (sessionName) {
            addSessionTab(formatShellDisplayName(sessionName), sessionName);
          }
          setInitialized(true);
        }
      }
    }

    void initLayout();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // react-doctor-disable-next-line react-doctor/exhaustive-deps -- intentional run-once mount bootstrap: re-running on any prop/callback change would re-initialize tabs and clobber the user's live terminal layout. The props (initialCommand/initialLabel/initialClaudeMode/initialSessionId) are mount-time inputs and addTab/addSessionTab are stable.
  }, []);

  const drainLaunches = useEffectEvent((event?: Event) => {
    const eventTargetId = event instanceof CustomEvent ? event.detail?.targetId : undefined;
    if (typeof eventTargetId === "string" && eventTargetId !== launchTargetId) return;
    for (const launch of drainTerminalLaunchQueue(launchTargetId)) {
      void createShellSessionTab(launch.label, DEFAULT_CWD, {
        tabId: launch.tabId,
        cmd: launch.command,
        compatMode: launch.command === "codex" ? "codex-tui" : undefined,
        preserveOnLateUnmount: true,
      }).then((terminalKey) => {
        if (!terminalKey) {
          // Retry through a deferred launch event, with a persisted cap that
          // prevents a temporarily unavailable runtime from becoming a hot loop.
          requeueFailedTerminalLaunch(launch.action, launch.retryCount, launch.tabId);
        }
      });
    }
  });

  useEffect(() => {
    if (!initialized) {
      return;
    }

    const handleLaunch = (event: Event) => drainLaunches(event);

    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- drains the external terminal-launch queue (module-level state populated by other shells) once it is ready; the resulting tabs are not derivable in render, so this is a legitimate external-source drain, not adjusted-from-props state
    drainLaunches();
    window.addEventListener(TERMINAL_LAUNCH_EVENT, handleLaunch);
    return () => window.removeEventListener(TERMINAL_LAUNCH_EVENT, handleLaunch);
  }, [initialized, launchTargetId]);

  useEffect(() => () => {
    if (launchTargetId) releaseTerminalLaunchTarget(launchTargetId);
  }, [launchTargetId]);

  const drainProviderSessions = useEffectEvent((event?: Event): Promise<void> => {
    const eventTargetId = event instanceof CustomEvent ? event.detail?.targetId : undefined;
    if (typeof eventTargetId === "string" && eventTargetId !== launchTargetId) return Promise.resolve();
    if (providerDrainInflightRef.current) return providerDrainInflightRef.current;
    if (providerDrainRetryTimerRef.current) {
      clearTimeout(providerDrainRetryTimerRef.current);
      providerDrainRetryTimerRef.current = null;
    }
    const operation = (async () => {
      const sessionIds = await drainExistingTerminalSessionQueueWithRetry(launchTargetId);
      if (!mountedRef.current) {
        for (const sessionId of sessionIds) enqueueExistingTerminalRef(sessionId);
        return;
      }
      for (const sessionId of sessionIds) {
        const existingTab = tabsRef.current.find((tab) => getSessionIds(tab.paneTree).includes(sessionId));
        if (existingTab) {
          setActiveTabId(existingTab.id);
          requestPaneFocus(getPaneIdsForSession(existingTab.paneTree, sessionId)[0] ?? getFirstPaneId(existingTab.paneTree));
        } else {
          addSessionTab(terminalRefDisplayName(sessionId) ?? formatShellDisplayName(sessionId), sessionId);
        }
      }
    })();
    providerDrainInflightRef.current = operation;
    void operation.finally(() => {
      if (providerDrainInflightRef.current === operation) providerDrainInflightRef.current = null;
      if (mountedRef.current && hasQueuedExistingTerminalSession(launchTargetId)
        && providerDrainRetryTimerRef.current === null) {
        providerDrainRetryTimerRef.current = setTimeout(() => {
          providerDrainRetryTimerRef.current = null;
          void drainProviderSessions();
        }, 5_000);
      }
    });
    return operation;
  });

  useEffect(() => {
    if (!initialized) return;
    const handleProviderSession = (event: Event) => {
      void drainProviderSessions(event);
    };
    void drainProviderSessions();
    window.addEventListener(PROVIDER_TERMINAL_SESSION_EVENT, handleProviderSession);
    return () => {
      window.removeEventListener(PROVIDER_TERMINAL_SESSION_EVENT, handleProviderSession);
      if (providerDrainRetryTimerRef.current) {
        clearTimeout(providerDrainRetryTimerRef.current);
        providerDrainRetryTimerRef.current = null;
      }
    };
  }, [initialized, launchTargetId]);

  const flushLayout = useEffectEvent(() => persistLayoutNow());

  const settleLayoutSave = useEffectEvent(function settle(saved: boolean, changeVersion: number) {
    if (saved) {
      terminalLayoutRetryAttemptRef.current = 0;
      terminalLayoutUnmountedRetryCountRef.current = 0;
      if (terminalLayoutChangeVersionRef.current === changeVersion) {
        terminalLayoutDirtyRef.current = false;
        return;
      }
    }
    if (!terminalLayoutDirtyRef.current || layoutSaveTimerRef.current) return;
    if (!mountedRef.current) {
      if (terminalLayoutUnmountedRetryCountRef.current >= MAX_UNMOUNTED_LAYOUT_SAVE_RETRIES) {
        return;
      }
      terminalLayoutUnmountedRetryCountRef.current += 1;
    }
    const retryAttempt = Math.min(terminalLayoutRetryAttemptRef.current, 4);
    terminalLayoutRetryAttemptRef.current = retryAttempt + 1;
    const retryDelayMs = Math.min(500 * (2 ** retryAttempt), 5_000);
    layoutSaveTimerRef.current = setTimeout(() => {
      layoutSaveTimerRef.current = null;
      const retryVersion = terminalLayoutChangeVersionRef.current;
      void flushLayout().then((retrySaved) => settle(retrySaved, retryVersion));
     }, retryDelayMs);
  });

  useEffect(() => {
    if (!initialized) {
      return;
    }

    if (!terminalLayoutHydratedRef.current) {
      terminalLayoutHydratedRef.current = true;
      if (!terminalLayoutDirtyRef.current) return;
    }
    if (terminalLayoutSkipNextDirtyRef.current) {
      terminalLayoutSkipNextDirtyRef.current = false;
      return;
    }
    terminalLayoutDirtyRef.current = true;
    terminalLayoutChangeVersionRef.current += 1;

    if (layoutSaveTimerRef.current) {
      clearTimeout(layoutSaveTimerRef.current);
    }

    const changeVersion = terminalLayoutChangeVersionRef.current;
    layoutSaveTimerRef.current = setTimeout(() => {
      layoutSaveTimerRef.current = null;
      void flushLayout().then((saved) => settleLayoutSave(saved, changeVersion));
    }, 500);

    return () => {
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
        layoutSaveTimerRef.current = null;
      }
    };
  }, [initialized, activeTabId, sidebarOpen, tabs]);

  useEffect(() => {
    const flushOnPageHide = () => {
      if (!initialized) {
        return;
      }
      if (!terminalLayoutDirtyRef.current) {
        return;
      }

      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
        layoutSaveTimerRef.current = null;
      }

      const changeVersion = terminalLayoutChangeVersionRef.current;
      void flushLayout().then((saved) => settleLayoutSave(saved, changeVersion));
    };

    window.addEventListener("pagehide", flushOnPageHide);
    return () => {
      window.removeEventListener("pagehide", flushOnPageHide);
    };
  }, [initialized]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    // Read the live value via ref (not a dep) so the observer is created once.
    // Depending on `sidebarOpen` recreated the observer on every toggle, and a
    // fresh observe() fires an immediate callback that snapped a just-expanded
    // sidebar shut in a narrow terminal — making the expand/minimize toggle
    // appear broken. Now it only collapses on an actual narrow resize.
    const observer = new ResizeObserver((entries) => {
      if ((entries[0]?.contentRect.width ?? 0) < 500 && sidebarOpenRef.current) setSidebarOpen(false);
    });
    // react-doctor-disable-next-line react-doctor/no-initialize-state -- false positive: observing the container may synchronously deliver the current size, but it only closes an already-open sidebar when the measured terminal width is narrow
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const closeTab = (tabId: string) => {
    const closingTab = tabsRef.current.find((tab) => tab.id === tabId);
    if (closingTab) {
      const paneIds = getAllPaneIds(closingTab.paneTree);
      markPanesClosing(paneIds);
    }
    log("close-tab", {
      tabId,
      paneIds: tabsRef.current.find((tab) => tab.id === tabId)?.paneTree ? getAllPaneIds(tabsRef.current.find((tab) => tab.id === tabId)!.paneTree) : [],
    });
    const prev = tabsRef.current;
    const next = prev.filter((tab) => tab.id !== tabId);
    setTabs(next);
    if (activeTabIdRef.current === tabId) {
      const idx = prev.findIndex((tab) => tab.id === tabId);
      const replacement = next[Math.min(idx, next.length - 1)];
      setActiveTabId(replacement?.id ?? "");
      requestPaneFocus(replacement ? getFirstPaneId(replacement.paneTree) : null);
    }
  };

  const splitPane = (paneId: string, dir: "horizontal" | "vertical") => {
    dispatchTerminalPaneAction(paneId, { type: "split", direction: dir === "horizontal" ? "right" : "down" });
  };

  const closePane = (paneId: string) => {
    dispatchTerminalPaneAction(paneId, { type: "close" });
  };

  const renameTab = (tabId: string, label: string) => {
    setTabs(prev => prev.map(t => t.id === tabId ? { ...t, label } : t));
  };

  const renameShellSession = (fromSessionId: string, toSessionId: string) => {
    setTabs(prev => {
      const nextTabs = prev.map((tab) => {
        const nextTree = renameSessionInTree(tab.paneTree, fromSessionId, toSessionId);
        const nextLabel =
          tab.label === fromSessionId || tab.label === formatShellDisplayName(fromSessionId)
            ? formatShellDisplayName(toSessionId)
            : tab.label;
        return nextTree === tab.paneTree && nextLabel === tab.label
          ? tab
          : { ...tab, label: nextLabel, paneTree: nextTree };
      });
      tabsRef.current = nextTabs;
      return nextTabs;
    });
  };

  const reorderTabs = (from: number, to: number) => {
    setTabs(prev => {
      const arr = [...prev];
      const [moved] = arr.splice(from, 1);
      arr.splice(to, 0, moved);
      return arr;
    });
  };

  const getCwd = () => sidebarSelectedPath ?? DEFAULT_CWD;

  const handleSessionAttached = (paneId: string, sessionId: string) => {
    log("session-attached", { paneId, sessionId });
    pendingPaneSessionsRef.current!.set(paneId, sessionId);
    setTabs((prev) => {
      const nextTabs = prev.map((tab) => {
        const nextTree = setPaneSessionId(tab.paneTree, paneId, sessionId);
        return nextTree === tab.paneTree ? tab : { ...tab, paneTree: nextTree };
      });
      tabsRef.current = nextTabs;
      return nextTabs;
    });
  };

  const shouldCachePane = (paneId: string) => {
    const keep = !closingPaneIdsRef.current!.has(paneId) && tabsRef.current.some((tab) => hasPaneId(tab.paneTree, paneId));
    log("should-cache-pane", {
      paneId,
      keep,
      tabs: tabsRef.current.map((tab) => ({
        tabId: tab.id,
        paneIds: getAllPaneIds(tab.paneTree),
      })),
    });
    return keep;
  };

  const shouldDestroyPane = (paneId: string) => {
    if (!closingPaneIdsRef.current!.has(paneId)) return false;
    return pendingPaneSessionsRef.current!.get(paneId) ?? true;
  };

  // A Herdr terminal that ends while shown gets the same ended state as one found
  // ended on restore. Matrix tabs keep their own exit and reconnect handling.
  const markHerdrSessionEnded = (sessionId: string) => {
    if (!isHerdrRefKey(sessionId)) return;
    setUnavailableSessionIds((current) => (current.includes(sessionId) ? current : [...current, sessionId]));
  };

  const recoverShellSession = async (sessionId: string, cwd: string): Promise<boolean> => {
    const ref = parseTerminalRefKey(sessionId);
    // A Herdr terminal is owned by herdr-core; Matrix never creates a tab in its workspace.
    if (!ref || isHerdrRefKey(sessionId)) return false;
    try {
      const res = await fetch(`${getGatewayUrl()}/api/terminal/workspaces/${encodeURIComponent(ref.workspaceId)}/tabs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Recovered terminal", cwd: cwd === "~" ? "" : cwd }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
      const data = await res.json() as { tab?: { id?: unknown } };
      if (typeof data.tab?.id !== "string") return false;
      const replacementId = terminalRefKey({ workspaceId: ref.workspaceId, tabId: data.tab.id });
      const nextTabs = tabsRef.current.map((tab) => ({
        ...tab,
        paneTree: renameSessionInTree(tab.paneTree, sessionId, replacementId),
      }));
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      setUnavailableSessionIds((current) => current.filter((name) => name !== sessionId));
      return true;
    } catch (err: unknown) {
      console.warn("Failed to recover terminal session:", err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  useEffect(() => {
    const livePaneIds = new Set<string>();
    for (const tab of tabs) {
      for (const paneId of getAllPaneIds(tab.paneTree)) {
        livePaneIds.add(paneId);
      }
    }
    for (const paneId of Array.from(pendingPaneSessionsRef.current!.keys())) {
      if (!livePaneIds.has(paneId)) {
        pendingPaneSessionsRef.current!.delete(paneId);
      }
    }

    log("tabs-changed", {
      tabs: tabs.map((tab) => ({
        tabId: tab.id,
        paneIds: getAllPaneIds(tab.paneTree),
      })),
    });
  }, [log, tabs]);

  useEffect(() => {
    if (!initialized) return undefined;
    const resizeTimer = window.setTimeout(() => {
      window.dispatchEvent(new Event("resize"));
    }, 220);
    return () => window.clearTimeout(resizeTimer);
  }, [activeTabId, initialized, sidebarOpen]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.repeat || !e.ctrlKey || !e.shiftKey || e.metaKey || e.altKey) return;
    switch (e.key.toUpperCase()) {
      case "T": e.preventDefault(); markTerminalLayoutDirty(); void createShellSessionTab("Shell", getCwd()); break;
      case "B": e.preventDefault(); markTerminalLayoutDirty(); setSidebarOpen(o => !o); break;
      case "Z": e.preventDefault(); markTerminalLayoutDirty(); void createShellSessionTab("Shell", getCwd()); break;
    }
  };

  const activeTab = tabs.find(t => t.id === activeTabId);
  const { create: createDesktopShell, creating: creatingDesktopShell } = useTerminalSessionCreate({
    createSession: () => createShellSessionTab("Shell", DEFAULT_CWD),
    onCreated: () => handleDesktopSessionStateChange({ count: 1, ready: true }),
  });

  // Studio: split, close, zoom and focus run on this pane tree (spec 2706 "Panes").
  const studioPanes = useStudioClientPanes({ tabsRef, setTabs, requestPaneFocus, markDirty: markTerminalLayoutDirty, launchTargetId, activeTabId, setActiveTabId, focusedPaneId });

  // Construct store-compatible interface for child components
  const storeApi = {
    tabs, activeTabId, sidebarOpen, sidebarWidth, sidebarSelectedPath, focusedPaneId, mobile, windowControls,
    terminalBackground: appChromeTheme.drawerBorder,
    addTab: (...args: Parameters<typeof addTab>) => {
      markTerminalLayoutDirty();
      return addTab(...args);
    },
    addSessionTab: (...args: Parameters<typeof addSessionTab>) => {
      markTerminalLayoutDirty();
      return addSessionTab(...args);
    },
    createShellSessionTab: (...args: Parameters<typeof createShellSessionTab>) => {
      markTerminalLayoutDirty();
      return createShellSessionTab(...args);
    },
    backgroundShellSession: (...args: Parameters<typeof backgroundShellSession>) => {
      markTerminalLayoutDirty();
      return backgroundShellSession(...args);
    },
    removeDeletedShellSessionFromLayout: (...args: Parameters<typeof removeDeletedShellSessionFromLayout>) => {
      markTerminalLayoutDirty();
      return removeDeletedShellSessionFromLayout(...args);
    },
    closeTab: (...args: Parameters<typeof closeTab>) => {
      markTerminalLayoutDirty();
      return closeTab(...args);
    },
    setActiveTab: (tabId: string) => {
      markTerminalLayoutDirty();
      activateTab(tabId);
    },
    renameTab: (...args: Parameters<typeof renameTab>) => {
      markTerminalLayoutDirty();
      return renameTab(...args);
    },
    renameShellSession: (...args: Parameters<typeof renameShellSession>) => {
      markTerminalLayoutDirty();
      return renameShellSession(...args);
    },
    reorderTabs: (...args: Parameters<typeof reorderTabs>) => {
      markTerminalLayoutDirty();
      return reorderTabs(...args);
    },
    splitPane,
    closePane,
    setFocusedPane: (paneId: string | null) => {
      markTerminalLayoutDirty();
      setFocusedPaneId(paneId);
    },
    setSidebarOpen: (value: SetStateAction<boolean>) => {
      markTerminalLayoutDirty();
      setSidebarOpen(value);
    },
    setSidebarWidth,
    setSidebarSelectedPath,
  };

  return (
    <div
      ref={containerRef}
      className="flex flex-col h-full w-full"
      style={{
        ...appChromeCssVars,
        background: "var(--terminal-app-window-bg)",
        color: "var(--terminal-chrome-fg)",
        fontFamily: TERMINAL_UI_FONT_FAMILY,
      }}
      role="application"
      aria-label="Terminal"
      data-terminal-design={terminalDesign ?? "default"}
      data-terminal-input-active={mobileInputActive ? "true" : "false"}
      onKeyDown={handleKeyDown}
    >
      <TerminalAppContext.Provider value={storeApi}><StudioClientPaneActionsContext.Provider value={studioPanes.run}>
        {mobile ? null : <TerminalAddressHoverLayer containerRef={containerRef} />}
        {mobile ? null : <TerminalQuickSearch containerRef={containerRef} />}
        <TerminalAccountAppearanceSync />
        {mobile ? (embeddedChrome ? <TerminalEmbeddedToolbar /> : <TerminalWorkspaceChrome />) : null}
        {terminalDesign && !mobile && !studioPanes.run ? <TerminalDesignTabStrip design={terminalDesign} instanceId={tabStripInstanceId} /> : null}
        <div
          className={mobile ? "relative flex flex-1 min-h-0 flex-col" : "relative flex flex-1 min-h-0"}
          style={{ background: "var(--terminal-app-body-bg)" }}
        >
          {sessionList ? (
            <div
              className={desktopParity && desktopSessionState.count === 0 ? "hidden" : "contents"}
              aria-hidden={desktopParity && desktopSessionState.count === 0 ? "true" : undefined}
            >
              <LocalTerminalSidebar
                canvasZoom={canvasZoom}
                desktopParity={desktopParity}
                onDesktopSessionStateChange={desktopParity ? handleDesktopSessionStateChange : undefined}
              />
            </div>
          ) : null}
          {desktopParity && desktopSessionState.count === 0 ? (
            <DesktopTerminalEmptyState
              ready={desktopSessionState.ready}
              creating={creatingDesktopShell}
              onCreate={() => void createDesktopShell()}
            />
          ) : activeTab ? (
            <div
              data-testid="terminal-content-surface"
              className="flex-1 min-w-0 min-h-0 flex"
              style={{
                padding: 0,
                background: terminalContentBackground,
                minHeight: mobile ? 0 : undefined,
              }}
            >
              <div
                className="flex flex-1 min-h-0 min-w-0 flex-col"
                // Tab linkage only exists while the design tab strip renders
                // (OS designs, desktop); ids are per-instance so multiple
                // terminal windows never cross-wire ARIA associations.
                {...(terminalDesign && !mobile && !studioPanes.run
                  ? {
                      role: "tabpanel",
                      id: `terminal-tabpanel-${tabStripInstanceId}`,
                      "aria-labelledby": `terminal-tab-${tabStripInstanceId}-${activeTab.id}`,
                    }
                  : {})}
              >
                {desktopParity ? (
                  <DesktopTerminalSessionHeader title={activeTab.label} terminalId={getFocusedSessionId(activeTab.paneTree, focusedPaneId)} sessionState={desktopSessionState} />
                ) : null}
                {!suspended && studioPanes.run ? (
                  <WebStudioTerminalLayout tab={activeTab} tabs={tabs} focusedPaneId={focusedPaneId} zoomedPaneId={studioPanes.zoomedIn(activeTab.paneTree)}
                    onFocusPane={requestPaneFocus} onAction={studioPanes.run} onEdit={studioPanes.editLayout} renameRequest={studioPanes.renameRequest}
                    onSelectTab={storeApi.setActiveTab} onCloseTab={studioPanes.closeTabView}
                    unavailableSessionIds={unavailableSessionIds}
                    surface={{ theme: designTheme, focusRequestId, onSessionAttached: handleSessionAttached, onSessionEnded: markHerdrSessionEnded,
                      shouldCacheOnUnmount: shouldCachePane, shouldDestroyOnUnmount: shouldDestroyPane, onRecoverSession: recoverShellSession,
                      allowRemoteResize: !mobile, suppressNativeKeyboard: mobile, ownership, canvasZoom }} />
                ) : !suspended ? (
                  <PaneGrid
                    paneTree={activeTab.paneTree}
                    zoomedPaneId={studioPanes.zoomedIn(activeTab.paneTree)}
                    theme={designTheme}
                    focusedPaneId={focusedPaneId}
                    focusRequestId={focusRequestId}
                    onFocusPane={setFocusedPaneId}
                    onSessionAttached={handleSessionAttached}
                    unavailableSessionIds={unavailableSessionIds}
                    onRecoverSession={recoverShellSession}
                    onSessionEnded={markHerdrSessionEnded}
                    shouldCachePane={shouldCachePane}
                    shouldDestroyPane={shouldDestroyPane}
                    allowRemoteResize={!mobile}
                    suppressNativeKeyboard={mobile}
                    ownership={ownership}
                    canvasZoom={canvasZoom}
                  />
                ) : null}
                {mobile && (
                  <>
                    <MobileTerminalActions
                      defaultCwd={DEFAULT_CWD}
                      background={terminalChromeBackground}
                      foreground={terminalChromeForeground}
                      accent={terminalChromeAccent}
                    />
                    <MobileCommandComposer
                      onSend={(data) => dispatchPaneInput(focusedPaneId, data)}
                      background={terminalChromeBackground}
                      foreground={terminalChromeForeground}
                      accent={terminalChromeAccent}
                      onFocusChange={setMobileInputActive}
                    />
                    <TerminalKeyBar
                      onSend={(data) => dispatchPaneInput(focusedPaneId, data)}
                      background={terminalChromeBackground}
                      foreground={terminalChromeForeground}
                      accent={terminalChromeAccent}
                      compactOnly={mobileInputActive}
                    />
                  </>
                )}
              </div>
            </div>
          ) : !initialized ? (
            <div className="flex-1" style={{ background: "var(--background)" }} />
          ) : (
            <div className="flex-1 flex items-center justify-center" style={{ color: "var(--muted-foreground)" }}>
              <div className="text-center">
                <p className="text-sm mb-2">No terminal tabs open</p>
                <button
                  type="button"
                  className="text-xs px-3 py-1.5 rounded cursor-pointer"
                  style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}
                  onClick={() => { void createShellSessionTab("Shell", DEFAULT_CWD); }}
                >
                  New Terminal
                </button>
              </div>
            </div>
          )}
        </div>
      </StudioClientPaneActionsContext.Provider></TerminalAppContext.Provider>
    </div>
  );
}
