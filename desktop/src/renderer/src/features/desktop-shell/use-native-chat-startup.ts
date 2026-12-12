import { useEffect, useRef } from "react";
import type { OsViewStateResponse } from "@matrix-os/contracts";
import { shouldOpenChatOnStartup } from "@matrix-os/ui";
import { useTabs } from "../../stores/tabs";
import { useDesktopSurfaces } from "../../stores/desktop-surfaces";
import type { MatrixApp } from "../apps/apps.api";
import { nativeTabOsViewPath, nativeTabRestoreAvailable, openNativeTabFromOsViewPath } from "./native-os-view-persistence";

/** Capture live navigation separately from our own restoration writes. */
export function useNativeStartupNavigation(entryKey: string) {
  const navigationChangedRef = useRef(false);
  const restoringRef = useRef(false);
  const currentEntryRef = useRef(entryKey);
  useEffect(() => {
    if (currentEntryRef.current === entryKey) return;
    currentEntryRef.current = entryKey;
    navigationChangedRef.current = false;
  }, [entryKey]);
  useEffect(() => {
    const stopTabs = useTabs.subscribe((state, previous) => {
      if (!restoringRef.current && (state.tabs !== previous.tabs || state.activeTabId !== previous.activeTabId)) {
        navigationChangedRef.current = true;
      }
    });
    const stopSurfaces = useDesktopSurfaces.subscribe((state, previous) => {
      if (!restoringRef.current && Object.values(state.surfaces).some((surface) =>
        surface.mode === "closed" && previous.surfaces[surface.tabId]?.mode !== "closed")) {
        navigationChangedRef.current = true;
      }
    });
    return () => { stopTabs(); stopSurfaces(); };
  }, [entryKey]);
  return { navigationChangedRef, restoringRef };
}

function createStartupEntry(entryKey: string) {
  const tabs = useTabs.getState().tabs;
  return {
    entryKey, consumed: false, restored: false,
    deferred: [] as string[],
    // Preserve entry intent before any restoration pass adds other apps.
    explicitLaunch: tabs.length > 0 && !tabs.some((tab) => tab.kind === "work"),
  };
}

export function useNativeChatStartup(input: {
  entryKey: string;
  loadSettled: boolean;
  surfacesRestored: boolean;
  modeHydrated: boolean;
  catalogSettled: boolean;
  durableState: OsViewStateResponse | null;
  installedApps: readonly MatrixApp[];
  destinations: readonly { path: string; open: () => void }[];
  navigationChangedRef: { current: boolean };
  restoringRef: { current: boolean };
  openChat: () => void;
}) {
  const stateRef = useRef(createStartupEntry(input.entryKey));
  useEffect(() => {
    if (stateRef.current.entryKey === input.entryKey) return;
    stateRef.current = createStartupEntry(input.entryKey);
  }, [input.entryKey]);
  useEffect(() => {
    const startup = stateRef.current;
    if (!input.loadSettled || !input.modeHydrated || !input.catalogSettled
      || (startup.consumed && startup.deferred.length === 0)) return;
    if (input.navigationChangedRef.current && !startup.restored) { startup.consumed = true; return; }
    const initialTabs = useTabs.getState();
    let opened = false;
    input.restoringRef.current = true;
    try {
      if (!startup.restored) {
        // The validated durable document is capped at 512 apps. Consume this snapshot
        // once, deduplicating against its first open path without a persistent cache.
        const apps = input.durableState?.document.apps ?? [];
        for (const [index, app] of apps.entries()) {
          if (app.state === "closed"
            || apps.findIndex((candidate) => candidate.path === app.path && candidate.state !== "closed") !== index
            || initialTabs.tabs.some((tab) => nativeTabOsViewPath(tab, input.installedApps) === app.path)) continue;
          const destinationPath = app.path.startsWith("__terminal__:") ? "__terminal__" : app.path;
          const destination = input.destinations.find((candidate) => candidate.path === destinationPath);
          if (!destination) {
            if (openNativeTabFromOsViewPath(app.path)) opened = true;
            else if (nativeTabRestoreAvailable(app.path) === false) startup.deferred.push(app.path);
            continue;
          }
          destination.open();
          opened = true;
          if (app.path.startsWith("__terminal__:") && app.path.length > "__terminal__:".length) {
            useTabs.getState().requestTerminalSession(app.path.slice("__terminal__:".length));
          }
        }
        // Restoring another app must not replace an already selected conversation.
        if (initialTabs.activeTabId) useTabs.getState().focusTab(initialTabs.activeTabId);
        startup.restored = true;
      } else if (startup.deferred.length > 0) {
        const openPaths = new Set(initialTabs.tabs.map((tab) => nativeTabOsViewPath(tab, input.installedApps)));
        startup.deferred = startup.deferred.filter((path) => {
          if (openPaths.has(path)) return false;
          if (!openNativeTabFromOsViewPath(path)) return true;
          opened = true;
          return false;
        });
        if (opened && initialTabs.activeTabId) useTabs.getState().focusTab(initialTabs.activeTabId);
      }
      if (startup.consumed || opened || !input.surfacesRestored) return;
      const chat = useTabs.getState().tabs.find((tab) => tab.kind === "work");
      const chatOpen = Boolean(chat && useDesktopSurfaces.getState().surfaces[chat.id]?.mode !== "closed");
      const open = shouldOpenChatOnStartup({
        settled: true, consumed: startup.consumed,
        // A native destination already present before restoration is an explicit entry.
        explicitLaunch: startup.explicitLaunch,
        navigationChanged: input.navigationChangedRef.current, chatOpen,
      });
      startup.consumed = true;
      if (open) input.openChat();
    } finally { input.restoringRef.current = false; }
  }, [input]);
}
