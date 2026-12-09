"use client";

/**
 * MobileShell — iOS/Android-style single-app-fullscreen shell rendered when
 * the viewport is phone-sized. Replaces Desktop on mobile.
 *
 * Why a separate component (instead of a "mobile" mode inside Desktop.tsx):
 * Desktop.tsx is ~2k lines of desktop-window-manager logic (drag, resize,
 * z-order, dock cascading). On a phone there is no concept of overlapping
 * windows — the right primitive is the OS itself: one foreground app, a
 * launcher, a dock, an app switcher.
 *
 * State scope:
 * - This shell owns its own foreground-app state. It does *not* drive
 *   useWindowManager.windows, because saving a layout from mobile would
 *   immediately rearrange the user's desktop on the next desktop session.
 * - It does fetch the same /api/apps registry as Desktop so users see the
 *   apps they've installed.
 */

import {useCompanyDriveChatLaunch} from "./useCompanyDriveChatLaunch";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFileWatcher } from "@/hooks/useFileWatcher";
import { AnimatePresence, motion, MotionConfig, type PanInfo } from "framer-motion";
import { toast } from "sonner";
import { MobileLauncher } from "./MobileLauncher";
import { useSharedLauncherApps } from "@/hooks/useSharedLauncherApps";
import { MobileDock } from "./MobileDock";
import { MobileAppIcon } from "./MobileAppIcon";
import type { MobileApp } from "./mobile-app";
import {
  appTransition,
  EASE_EMPHASIZED,
  fadeUp,
  staggerContainer,
  tapScale,
} from "@/lib/motion";
import { useChatContext } from "@/stores/chat-context";
import { ShellMobileMatrixAgent } from "../matrix-agent/ShellMobileMatrixAgent";
import { mobileAppsFromBootstrap } from "./mobile-app";
import { getGatewayUrl } from "@/lib/gateway";
import { webShellIconUrlForApp, webGalleryLauncherIconUrl } from "@/lib/web-desktop-app-launch";
import { nameToSlug } from "@/lib/utils";
import { normalizeAppBridgeLaunchPath, routeAppBridgeLaunch } from "@/lib/builtin-apps";
import {
  loadShellSnapshot,
  saveShellSnapshot,
  type ShellBootstrapSnapshot,
  type ShellSnapshotScope,
} from "@/lib/shell-snapshot-cache";
import { HERMES_CHAT_HIDDEN } from "@/lib/feature-flags";
import { TerminalApp } from "@/components/terminal/TerminalApp";
import { MOBILE_TERMINAL_INPUT_ACTIVE_EVENT, type MobileTerminalInputActiveDetail } from "@/components/terminal/mobile-terminal-events";
import { FileBrowser } from "@/components/file-browser/FileBrowser";
import { ChatApp } from "@/components/ChatApp";
import { AppViewer } from "@/components/AppViewer";
import { Settings } from "@/components/Settings";
import { PreviewWindow } from "@/components/preview-window/PreviewWindow";
import { enqueueTerminalLaunch, type TerminalLaunchAction } from "@/lib/terminal-launch";
import { enqueueExistingProviderTerminal } from "@/lib/provider-terminal-session";
import { OPEN_PROVIDER_SETTINGS_EVENT } from "@/lib/canonical-provider-setup";
import {
  createTerminalLayoutId,
  type TerminalPersistence,
} from "@/lib/terminal-window-metadata";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { sharedAppWindowPath, sharedAppWindowTitle } from "@/lib/shared-app-target";

interface OpenApp {
  id: string;
  app: MobileApp;
  openedAt: number;
  terminalLayoutId?: string;
  terminalPersistence?: TerminalPersistence;
  sharedTerminalScopeId?: string;
  sharedAppTarget?: CollaborativeAppDirectoryItem;
}

const FETCH_TIMEOUT_MS = 10_000;
const MAX_TERMINAL_INSTANCES = 5;

function mobileTerminalCapacityAction<T extends {
  id: string;
  sharedTerminalScopeId?: string;
}>(
  terminals: readonly T[],
  requestedSharedScopeId?: string,
): { kind: "open" } | { kind: "focus"; terminal: T } | { kind: "reject" } {
  if (requestedSharedScopeId) {
    const existing = terminals.find((terminal) => (
      terminal.sharedTerminalScopeId === requestedSharedScopeId
    ));
    if (existing) return { kind: "focus", terminal: existing };
    if (terminals.length >= MAX_TERMINAL_INSTANCES) return { kind: "reject" };
  }
  if (terminals.length < MAX_TERMINAL_INSTANCES) return { kind: "open" };
  const latest = terminals[terminals.length - 1];
  return latest ? { kind: "focus", terminal: latest } : { kind: "open" };
}

const BUILT_IN_APPS: MobileApp[] = [
  { id: "terminal", name: "Terminal", path: "__terminal__", iconSlug: "terminal" },
  { id: "files", name: "Files", path: "__file-browser__", iconSlug: "files" },
  ...(HERMES_CHAT_HIDDEN
    ? []
    : [{ id: "chat", name: "Chat", path: "__chat__", iconSlug: "chat" } as MobileApp]),
];


function mergeMobileApps(base: MobileApp[], installed: MobileApp[]): MobileApp[] {
  const seen = new Set(base.map((p) => p.path));
  const merged = [...base];
  for (const app of installed) {
    if (seen.has(app.path)) continue;
    seen.add(app.path);
    merged.push(app);
  }
  return merged;
}

const SWITCHER_CLOSE_BUTTON_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  background: "color-mix(in srgb, var(--foreground) 6%, transparent)",
  border: "1px solid color-mix(in srgb, var(--foreground) 14%, transparent)",
  color: "inherit",
  borderRadius: 999,
  width: 44,
  height: 44,
  cursor: "pointer",
  opacity: 0.85,
  fontSize: 20,
  lineHeight: 1,
};

const SWITCHER_RESUME_BUTTON_STYLE: CSSProperties = {
  alignSelf: "center",
  marginTop: 4,
  background: "var(--primary, #c2703a)",
  color: "var(--primary-foreground, #fff)",
  border: "none",
  borderRadius: 999,
  padding: "10px 18px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};

interface MobileShellProps {
  launchAppPath?: string | null;
  sharedTerminalScopeId?: string | null;
  onOpenCommandPalette?: () => void;
  cacheScope?: ShellSnapshotScope | null;
}

// react-doctor-disable-next-line react-doctor/prefer-useReducer -- the five states (apps, openStack, view, settingsOpen, time) are independent concerns with separate update sites and lifecycles (registry load, foreground stack, view mode, settings dialog, clock tick), not one related state machine; collapsing them into a reducer would couple unrelated transitions and is not a mechanical, behavior-identical change.
export function MobileShell({ launchAppPath, sharedTerminalScopeId, onOpenCommandPalette, cacheScope }: MobileShellProps) {
  const chat = useChatContext();
  const sharedLauncher = useSharedLauncherApps(true);

  const [apps, setApps] = useState<MobileApp[]>(() => mergeMobileApps(
    BUILT_IN_APPS,
    mobileAppsFromBootstrap(loadShellSnapshot(cacheScope)?.bootstrap),
  ));
  const [openStack, setOpenStack] = useState<OpenApp[]>([]);
  const [view, setView] = useState<"launcher" | "app" | "switcher">("launcher");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDefaultSection, setSettingsDefaultSection] = useState<"appearance" | "agents-providers">("agents-providers");
  // The provider gear named Agents & providers, so a planless account is not redirected to Billing.
  const [providerSettingsRequested, setProviderSettingsRequested] = useState(false);
  const [time, setTime] = useState("--:--");
  const [terminalInputActiveId, setTerminalInputActiveId] = useState<string | null>(null);
  const stackRef = useRef(openStack);
  const appsRef = useRef(apps);
  useEffect(() => { appsRef.current = apps; }, [apps]);
  const launchPathConsumedRef = useRef<string | null>(null);
  const appsRefreshGenerationRef = useRef(0);
  useEffect(() => {
    stackRef.current = openStack;
  }, [openStack]);

  const top = openStack[openStack.length - 1];
  const topIsTerminal = view === "app" && !!top?.app.path.startsWith("__terminal__");
  const hideBottomDock = topIsTerminal && terminalInputActiveId === top?.id;

  useEffect(() => {
    const tick = () => setTime(formatClock(new Date()));
    // react-doctor-disable-next-line react-doctor/no-initialize-state -- intentional hydration-stable clock: SSR renders "--:--" and the mount effect fills client-local time; covered by the mobile shell hydration placeholder regression test.
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const openProviderSettings = () => {
      setSettingsDefaultSection("agents-providers");
      setProviderSettingsRequested(true);
      setSettingsOpen(true);
    };
    window.addEventListener(OPEN_PROVIDER_SETTINGS_EVENT, openProviderSettings);
    return () => window.removeEventListener(OPEN_PROVIDER_SETTINGS_EVENT, openProviderSettings);
  }, []);

  useEffect(() => {
    const handleTerminalInputActive = (event: Event) => {
      const detail = (event as CustomEvent<MobileTerminalInputActiveDetail>).detail;
      if (!detail || typeof detail.terminalId !== "string") return;
      if (detail.active) {
        setTerminalInputActiveId(detail.terminalId);
        return;
      }
      setTerminalInputActiveId((current) => (current === detail.terminalId ? null : current));
    };
    window.addEventListener(MOBILE_TERMINAL_INPUT_ACTIVE_EVENT, handleTerminalInputActive);
    return () => window.removeEventListener(MOBILE_TERMINAL_INPUT_ACTIVE_EVENT, handleTerminalInputActive);
  }, []);

  useEffect(() => {
    if (!topIsTerminal || terminalInputActiveId !== top?.id) {
      // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- event-state cleanup: this clears mobile terminal input mode when the active foreground app is no longer the terminal that opened the input. It cannot be derived during render because MOBILE_TERMINAL_INPUT_ACTIVE_EVENT is an external DOM event source.
      setTerminalInputActiveId(null);
    }
  }, [terminalInputActiveId, top?.id, topIsTerminal]);

  const refreshInstalledApps = useCallback(async (isCancelled: () => boolean = () => false) => {
    const generation = ++appsRefreshGenerationRef.current;
    try {
      const res = await fetch(`${getGatewayUrl()}/api/shell/bootstrap`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return;
      const bootstrap = await res.json() as ShellBootstrapSnapshot | { name: string; path: string; icon?: string }[];
      if (isCancelled() || generation !== appsRefreshGenerationRef.current) return;
      if (!Array.isArray(bootstrap)) {
        saveShellSnapshot(cacheScope, { bootstrap });
      }
      setApps(mergeMobileApps(BUILT_IN_APPS, mobileAppsFromBootstrap(bootstrap)));
    } catch (err: unknown) {
      console.warn("[mobile-shell] failed to load /api/shell/bootstrap:", err instanceof Error ? err.message : err);
    }
  }, [cacheScope]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- guarded mount load of the installed-apps registry: it runs once on mount, aborts via AbortSignal.timeout, and is cancellation-guarded by the `cancelled` flag in cleanup. A data-fetching library would be overkill for this single shell-bootstrap read.
  useEffect(() => {
    let cancelled = false;
    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- refreshInstalledApps always awaits the bounded bootstrap fetch and JSON parse before setApps, so this invocation cannot update state synchronously inside the effect.
    void refreshInstalledApps(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [refreshInstalledApps]);

  useFileWatcher((path) => {
    if (path === "system/theme.json") {
      void refreshInstalledApps();
    }
  });

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity is consumed by the launch-path useEffect dependency array below; removing useCallback would re-run that effect on every render and could re-open the launch app.
  const openApp = useCallback((app: MobileApp, options?: {
    sharedTerminalScopeId?: string;
    sharedAppTarget?: CollaborativeAppDirectoryItem;
  }): boolean => {
    if (app.path.startsWith("__terminal__") && options?.sharedTerminalScopeId) {
      const currentTerminals = stackRef.current.filter((entry) => entry.app.path.startsWith("__terminal__"));
      if (mobileTerminalCapacityAction(currentTerminals, options.sharedTerminalScopeId).kind === "reject") {
        toast("Close a Terminal before opening this shared session");
        return false;
      }
    }
    setOpenStack((prev) => {
      // Bring existing instance to the front rather than open a duplicate
      // (terminals are the only deliberately-multi-instance case and we
      // special-case them).
      if (app.path.startsWith("__terminal__")) {
        const terminalInstances = prev.filter((entry) => entry.app.path.startsWith("__terminal__"));
        const action = mobileTerminalCapacityAction(terminalInstances, options?.sharedTerminalScopeId);
        if (action.kind === "focus") {
          return [...prev.filter((entry) => entry.id !== action.terminal.id), action.terminal];
        }
        if (action.kind === "reject") return prev;
        const id = `term:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        return [...prev, {
          id,
          app,
          openedAt: Date.now(),
          ...(options?.sharedTerminalScopeId
            ? { terminalPersistence: "ephemeral" as const, sharedTerminalScopeId: options.sharedTerminalScopeId }
            : { terminalLayoutId: createTerminalLayoutId(), terminalPersistence: "durable" as const }),
        }];
      }
      const existing = prev.findIndex((o) => normalizeAppBridgeLaunchPath(o.app.path) === normalizeAppBridgeLaunchPath(app.path));
      if (existing >= 0) {
        const next = prev.slice();
        const [taken] = next.splice(existing, 1);
        next.push(options?.sharedAppTarget ? { ...taken, sharedAppTarget: options.sharedAppTarget } : taken);
        return next;
      }
      const id = `${app.id}:${Date.now().toString(36)}`;
      return [...prev, {
        id,
        app,
        openedAt: Date.now(),
        ...(options?.sharedAppTarget ? { sharedAppTarget: options.sharedAppTarget } : {}),
      }];
    });
    setView("app");
    return true;
  }, []);

  const openSharedApp = useCallback((target: CollaborativeAppDirectoryItem) => {
    const path = sharedAppWindowPath(target);
    openApp({
      id: `shared-app:${target.scopeId}`, name: sharedAppWindowTitle(target), path, iconSlug: "apps",
      ...(target.iconUrl ? { iconUrl: target.iconUrl } : {}),
    }, {
      sharedAppTarget: target,
    });
  }, [openApp]);

  const openAppFromBridge = useCallback((name: string, requestedPath: string) => {
    routeAppBridgeLaunch(name, requestedPath, (title, path) => {
      const registered = appsRef.current.find((candidate) => normalizeAppBridgeLaunchPath(candidate.path) === path);
      openApp(registered ? { ...registered, path } : {
        id: `app:${path}`, name: title, path, iconSlug: nameToSlug(title),
      });
    });
  }, [openApp]);

  const openAgentSetupTerminal = useCallback((action: TerminalLaunchAction) => {
    const terminal = BUILT_IN_APPS.find((app) => app.path === "__terminal__");
    if (!terminal) return;
    const terminals = stackRef.current.filter((entry) => entry.app.path === "__terminal__");
    const reusable = terminals.find((entry) => (
      entry.terminalPersistence === "ephemeral" && !entry.sharedTerminalScopeId
    ));
    if (!reusable && terminals.length >= MAX_TERMINAL_INSTANCES) {
      toast("Close a Terminal before starting setup");
      return;
    }
    const id = reusable?.id ?? `term:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setOpenStack((previous) => {
      if (reusable) {
        return [...previous.filter((entry) => entry.id !== reusable.id), reusable];
      }
      return [...previous, {
        id,
        app: terminal,
        openedAt: Date.now(),
        terminalPersistence: "ephemeral",
      }];
    });
    setSettingsOpen(false);
    setView("app");
    enqueueTerminalLaunch(action, id);
  }, []);

  const openExistingProviderTerminal = useCallback((sessionId: string) => {
    const terminal = BUILT_IN_APPS.find((app) => app.path === "__terminal__");
    if (!terminal) return;
    const terminals = stackRef.current.filter((entry) => (
      entry.app.path === "__terminal__" && !entry.sharedTerminalScopeId
    ));
    const reusable = terminals[terminals.length - 1];
    const id = reusable?.id ?? `term:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    setOpenStack((previous) => reusable
      ? [...previous.filter((entry) => entry.id !== reusable.id), reusable]
      : [...previous, { id, app: terminal, openedAt: Date.now() }]);
    setSettingsOpen(false);
    setView("app");
    enqueueExistingProviderTerminal(sessionId, id);
  }, []);

  useCompanyDriveChatLaunch(()=>{const app=apps.find(item=>item.path==="__chat__");if(app)openApp(app);});

  const terminalInstanceCount = openStack.reduce((count, entry) => (
    entry.app.path.startsWith("__terminal__") ? count + 1 : count
  ), 0);

  useEffect(() => {
    if (!launchAppPath) return;
    const launchRequestKey = sharedTerminalScopeId
      ? `${launchAppPath}?sharedScope=${encodeURIComponent(sharedTerminalScopeId)}`
      : launchAppPath;
    if (launchPathConsumedRef.current === launchRequestKey) return;
    const app = apps.find((candidate) => candidate.path === launchAppPath);
    if (!app) return;
    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect, react-doctor/no-derived-state, react-doctor/no-adjust-state-on-prop-change -- imperative side effect, not derived state: opening an app in response to a one-shot `launchAppPath` request. The launchPathConsumedRef dedupe ensures it fires once per distinct path; `openStack` is genuine foreground-app state that the user mutates afterward, so it cannot be recomputed from `launchAppPath` in render.
    const opened = openApp(
      sharedTerminalScopeId ? { ...app, name: "Shared Terminal" } : app,
      sharedTerminalScopeId ? { sharedTerminalScopeId } : undefined,
    );
    if (opened) launchPathConsumedRef.current = launchRequestKey;
  }, [apps, launchAppPath, openApp, sharedTerminalScopeId, terminalInstanceCount]);

  const closeApp = (openId: string) => {
    const closed = stackRef.current.find((o) => o.id === openId);
    setOpenStack((prev) => {
      const next = prev.filter((o) => o.id !== openId);
      if (next.length === 0) {
        setView("launcher");
      }
      return next;
    });
    if (closed) toast(`Closed ${closed.app.name}`);
  };

  const closeAll = () => {
    const count = stackRef.current.length;
    setOpenStack([]);
    setView("launcher");
    if (count > 0) toast(`Closed ${count} app${count === 1 ? "" : "s"}`);
  };

  const showSwitcher = () => {
    if (openStack.length === 0) return;
    setView("switcher");
  };

  const displayApps = apps.map(app => ({ ...app, iconUrl: webShellIconUrlForApp(app) }));
  const pinnedDock = displayApps.filter((a) => ["terminal", "files", "chat"].includes(a.id)).slice(0, 4);

  // Touch: swipe from the bottom edge up by >40px when an app is foregrounded
  // opens the app switcher (matches iOS swipe-up). Done with pointer events
  // on a dedicated bottom strip, below the dock buttons.
  const edgeSensorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = edgeSensorRef.current;
    if (!el) return;
    let startY = 0;
    const onDown = (e: PointerEvent) => {
      startY = e.clientY;
      el.setPointerCapture(e.pointerId);
    };
    const onUp = (e: PointerEvent) => {
      const dy = startY - e.clientY;
      el.releasePointerCapture(e.pointerId);
      if (dy > 60) {
        if (stackRef.current.length > 0) setView("switcher");
        else setView("launcher");
      } else if (dy > 20) {
        setView("launcher");
      }
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
    };
  }, []);

  return (
    <MotionConfig reducedMotion="user">
    <div
      data-testid="mobile-shell"
      className="flex h-full w-full flex-col"
      style={{
        background: "var(--background, #1f2620)",
        color: "var(--foreground, #f4ede0)",
        paddingTop: "env(safe-area-inset-top, 0px)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }}
    >
      <header
        className="flex items-center justify-between px-4 text-xs"
        style={{ height: 28, color: "var(--muted-foreground)" }}
      >
        <span data-testid="mobile-shell-clock" style={{ fontWeight: 600 }}>{time}</span>
        <span style={{ opacity: 0.7 }}>{view === "app" && top ? top.app.name : "Matrix OS"}</span>
        <button
          type="button"
          aria-label="Command palette"
          onClick={() => onOpenCommandPalette?.()}
          style={{
            background: "transparent",
            border: "none",
            color: "inherit",
            fontSize: 16,
            opacity: 0.7,
            padding: 0,
          }}
        >
          ⌘
        </button>
      </header>

      <main className="relative flex-1 overflow-hidden">
        {/* App stack: keep mounted to preserve state (terminal sessions etc).
            Visibility flips based on view + top of stack. */}
        {openStack.map((o, i) => {
          const isTop = i === openStack.length - 1;
          const visible = view === "app" && isTop;
          return (
            <motion.div
              key={o.id}
              aria-hidden={!visible}
              inert={!visible}
              // Kept mounted (never unmounted) to preserve live app state such as
              // terminal sessions; we animate opacity/transform instead of
              // toggling `visibility`, so foregrounding an app slides + fades in.
              initial={false}
              animate={
                visible
                  ? { opacity: 1, y: 0, scale: 1 }
                  : { opacity: 0, y: 16, scale: 0.985 }
              }
              transition={{ duration: 0.32, ease: EASE_EMPHASIZED }}
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: visible ? "auto" : "none",
                background: "var(--background)",
              }}
            >
              <MobileAppFrame openApp={o} chat={chat} visible={visible} onOpenApp={openAppFromBridge}
                onOpenSharedApp={openSharedApp} />
            </motion.div>
          );
        })}

        <AnimatePresence initial={false}>
          {view === "launcher" && (
            <motion.div
              key="launcher"
              className="absolute inset-0"
              style={{ background: "var(--background)" }}
              variants={appTransition}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              <MobileLauncher
                sharedDirectory={sharedLauncher}
                apps={[...displayApps, ...sharedLauncher.apps.map((app) => ({ ...app, id: app.path, iconSlug: "apps" }))]}
                onOpen={(app) => app.sharedAppTarget ? openSharedApp(app.sharedAppTarget) : openApp(app)}
                onOpenSettings={() => {
                  setSettingsDefaultSection("agents-providers");
                  setSettingsOpen(true);
                }}
                openStackCount={openStack.length}
                onShowSwitcher={showSwitcher}
                onCloseAll={closeAll}
              />
            </motion.div>
          )}

          {view === "switcher" && (
            <motion.div
              key="switcher"
              className="absolute inset-0"
              variants={appTransition}
              initial="initial"
              animate="animate"
              exit="exit"
            >
              <AppSwitcher
                open={openStack}
                onResume={() => setView("app")}
                onSelect={(id) => {
                  setOpenStack((prev) => {
                    const idx = prev.findIndex((o) => o.id === id);
                    if (idx < 0) return prev;
                    const next = prev.slice();
                    const [taken] = next.splice(idx, 1);
                    next.push(taken);
                    return next;
                  });
                  setView("app");
                }}
                onClose={closeApp}
                onCloseAll={closeAll}
                onBack={() => setView(top ? "app" : "launcher")}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      <MobileDock galleryIconUrl={webGalleryLauncherIconUrl(apps)}
        apps={pinnedDock}
        currentPath={view === "app" ? top?.app.path : undefined}
        view={view}
        hidden={hideBottomDock}
        openCount={openStack.length}
        onOpen={openApp}
        onShowApps={() => setView("launcher")}
        onShowSwitcher={showSwitcher}
      />

      <div
        ref={edgeSensorRef}
        aria-hidden
        style={{
          display: hideBottomDock ? "none" : "block",
          height: 12,
          flexShrink: 0,
          background: "var(--background)",
          touchAction: "none",
        }}
      />

      <ShellMobileMatrixAgent chat={chat} openChat={() => openAppFromBridge("Chat", "__chat__")} />
      <Settings
        open={settingsOpen}
        onOpenChange={(open) => { setSettingsOpen(open); if (!open) setProviderSettingsRequested(false); }}
        defaultSection={settingsDefaultSection}
        sectionExplicit={providerSettingsRequested}
        onOpenAgentTerminal={openAgentSetupTerminal}
        onOpenProviderTerminalSession={openExistingProviderTerminal}
        onOpenImportedChat={(chatId) => {
          const chatApp = apps.find((app) => app.path === "__chat__");
          if (!chatApp) return;
          chat?.switchConversation(chatId);
          setSettingsOpen(false);
          openApp(chatApp);
        }}
      />
    </div>
    </MotionConfig>
  );
}

function MobileAppFrame({
  openApp,
  chat,
  visible,
  onOpenApp,
  onOpenSharedApp,
}: {
  openApp: OpenApp;
  visible: boolean;
  chat: ReturnType<typeof useChatContext>;
  onOpenApp: (name: string, path: string) => void;
  onOpenSharedApp: (target: CollaborativeAppDirectoryItem) => void;
}) {
  const { app, id: openId } = openApp;
  if (app.path.startsWith("__terminal__")) {
    return (
      <TerminalApp
        sharedScopeId={openApp.sharedTerminalScopeId ?? null}
        key={openId}
        mobile
        launchTargetId={openId}
        layoutId={openApp.terminalLayoutId}
        persistence={openApp.terminalPersistence ?? "durable"}
      />
    );
  }
  if (app.path === "__file-browser__") {
    return <FileBrowser windowId={openId} mobile />;
  }
  if (app.path === "__preview-window__") {
    return <PreviewWindow />;
  }
  if (app.path === "__chat__") {
    if (!chat) {
      return (
        <div className="flex h-full items-center justify-center text-sm opacity-70">
          Chat unavailable
        </div>
      );
    }
    return (
      <ChatApp
        active={visible}
        visible={visible}
        collaborationView={chat.collaborationView}
        onOpenSharedChat={chat.openSharedChat}
        onOpenSharedProject={chat.openSharedProject}
        onOpenSharedHome={chat.openSharedHome}
        onOpenSharedApp={onOpenSharedApp}
                filterUnreadOnly={chat.unreadOnly}
                onUnreadFilterChange={chat.setUnreadOnly}
                readState={chat.readState}
                displayedThroughSeq={chat.displayedThroughSeq}
                onUpdateReadState={chat.updateReadState}
        mobile
        messages={chat.messages}
        sessionId={chat.sessionId}
        loadedChatId={chat.loadedChatId}
        busy={chat.busy}
        activeRunId={chat.activeRunId}
        onAbortCurrent={chat.abortCurrent}
        connected={chat.connected}
        conversations={chat.conversations}
        onNewChat={(projectId) => void chat.newChat(projectId)}
        onSwitchConversation={chat.switchConversation}
        activeConversationTitle={chat.activeConversationTitle}
        onRenameConversation={chat.renameConversation}
        onSubmit={chat.submitMessage}
              agentClient={chat.agentClient} agentSummaryClient={chat.agentSummaryClient} authorityKey={chat.authorityKey} gatewayUrl={chat.gatewayUrl} composerIdentity={chat.composerIdentity} isCurrentAuthority={chat.isCurrentAuthority} navigationFresh={chat.navigationFresh} navigationClassifications={chat.navigationClassifications} botEventRevision={chat.botEventRevision} routineOriginChat={chat.routineOriginChat} routineOriginEvents={chat.routineOriginEvents} queuedTurns={chat.queuedTurns} onCancelQueuedTurn={chat.cancelQueuedTurn} onSteerQueuedTurn={chat.steerQueuedTurn} canSteerQueuedTurns={chat.canSteerQueuedTurns} chatProjectId={chat.chatProjectId} chatFileScope={chat.chatFileScope} onSetChatProject={chat.setChatProject} navigationTruncated={chat.navigationTruncated} chatChangeRevision={chat.chatChangeRevision} chatReadStateUpdates={chat.chatReadStateUpdates} chatRunStatusChange={chat.chatRunStatusChange} planAwaitingApproval={chat.planAwaitingApproval}
              loadNavigationPage={chat.navigationPage} searchConversations={chat.searchConversations} navigationUpdatedAt={chat.navigationUpdatedAt}
        onSubmitApproval={chat.submitApproval}
        onRetryTurn={chat.retryTurn}
                browserPermissions={chat.browserPermissions}
        onSubmitInput={chat.submitInput}
        providerSelection={chat.providerSelection}
              executionControls={chat.executionControls}
        boundProviderInstanceId={chat.boundProviderInstanceId}
        composerDraftRequest={chat.composerDraftRequest}
        onComposerDraftConsumed={chat.consumeComposerDraft}
      />
    );
  }
  if (openApp.sharedAppTarget) {
    return <AppViewer path={app.path} sharedAppTarget={openApp.sharedAppTarget} onOpenApp={onOpenApp} />;
  }
  if (app.path.startsWith("__")) {
    // Unknown built-in path: render a clear message instead of falling through
    // to AppViewer, which would resolve "__foo__" to /files/__foo__ → 404.
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <div style={{ fontSize: 14, fontWeight: 600 }}>This app isn&apos;t available on mobile yet</div>
        <div style={{ fontSize: 12, opacity: 0.7 }}>Path: {app.path}</div>
      </div>
    );
  }
  // Web Mobile has no title-bar Share, so owner apps keep the inline organization share.
  return <AppViewer path={app.path} onOpenApp={onOpenApp} inlineShareControls />;
}

function AppSwitcher({
  open,
  onResume,
  onSelect,
  onClose,
  onCloseAll,
  onBack,
}: {
  open: OpenApp[];
  onResume: () => void;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onCloseAll: () => void;
  onBack: () => void;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-5 pt-4 pb-2">
        <button
          onClick={onBack}
          type="button"
          style={{
            background: "transparent",
            border: "none",
            color: "inherit",
            fontSize: 14,
            opacity: 0.7,
          }}
        >
          ← Back
        </button>
        <div style={{ fontSize: 14, fontWeight: 600 }}>Open apps</div>
        <button
          onClick={onCloseAll}
          type="button"
          style={{
            background: "transparent",
            border: "none",
            color: "inherit",
            fontSize: 12,
            opacity: 0.6,
          }}
        >
          Close all
        </button>
      </div>
      <motion.div
        variants={staggerContainer(0.05)}
        initial="initial"
        animate="animate"
        style={{
          flex: 1,
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          padding: 16,
        }}
      >
        {open
          .slice()
          .reverse()
          .map((o) => (
            <motion.div
              key={o.id}
              layout
              variants={fadeUp}
              // Swipe a card left/right to dismiss the app (≥96px throw).
              drag="x"
              dragConstraints={{ left: 0, right: 0 }}
              dragElastic={0.12}
              onDragEnd={(_event: unknown, info: PanInfo) => {
                if (Math.abs(info.offset.x) > 96) onClose(o.id);
              }}
              whileDrag={{ scale: 0.98, cursor: "grabbing" }}
              className="surface-glass elevation-2 border"
              style={{
                borderRadius: 18,
                padding: 14,
                display: "flex",
                gap: 12,
                alignItems: "center",
                touchAction: "pan-y",
              }}
            >
              <MobileAppIcon slug={o.app.iconSlug} iconUrl={o.app.iconUrl} size={44} fallbackName={o.sharedAppTarget ? o.app.name : undefined} />
              <button
                onClick={() => onSelect(o.id)}
                type="button"
                style={{
                  flex: 1,
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  color: "inherit",
                  cursor: "pointer",
                  padding: 0,
                }}
              >
                <div style={{ fontSize: 14, fontWeight: 600 }}>{o.app.name}</div>
                <div style={{ fontSize: 12, opacity: 0.6 }}>
                  Opened {new Date(o.openedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </div>
              </button>
              <motion.button
                onClick={() => onClose(o.id)}
                type="button"
                aria-label={`Close ${o.app.name}`}
                whileTap={{ scale: 0.85 }}
                whileHover={{ rotate: 90 }}
                transition={{ duration: 0.18, ease: EASE_EMPHASIZED }}
                style={SWITCHER_CLOSE_BUTTON_STYLE}
              >
                ×
              </motion.button>
            </motion.div>
          ))}
        {open.length > 0 && (
          <>
            <p
              aria-hidden
              style={{ fontSize: 11, textAlign: "center", opacity: 0.4, marginTop: 2 }}
            >
              Swipe a card aside to close
            </p>
            <motion.button
              onClick={onResume}
              type="button"
              {...tapScale}
              style={SWITCHER_RESUME_BUTTON_STYLE}
            >
              Resume foreground app
            </motion.button>
          </>
        )}
      </motion.div>
    </div>
  );
}

function formatClock(d: Date): string {
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
