"use client";

import { useEffect, useRef, type RefObject } from "react";
import { shouldOpenChatOnStartup } from "@matrix-os/ui";
import { useDesktopMode } from "@/stores/desktop-mode";
import { isPreVpsBillingSetupRoute } from "@/lib/pre-vps-shell";
import { useWindowManager } from "@/hooks/useWindowManager";

/**
 * Per page-session entry: whether the automatic Chat launch ran, and which launch link was consumed.
 * A view switch remounts this hook (Web Desktop <-> Studio); without it Chat and the launch link replay.
 * Bounded; oldest entry drops first.
 */
const consumedStartups = new Map<string, { chat: boolean; launch: string | null }>();
const CONSUMED_STARTUPS_CAP = 16;
function rememberStartup(entryKey: string, patch: Partial<{ chat: boolean; launch: string | null }>): void {
  const current = consumedStartups.get(entryKey) ?? { chat: false, launch: null };
  consumedStartups.delete(entryKey);
  if (consumedStartups.size >= CONSUMED_STARTUPS_CAP) consumedStartups.delete(consumedStartups.keys().next().value!);
  consumedStartups.set(entryKey, { ...current, ...patch });
}

export function useDesktopChatStartup({
  entryKey, settled, navigationChangedRef, launchAppPath, sharedTerminalScopeId,
  apps, dockXOffset, focusCanvasWindow, openAppOrFocus,
}: {
  entryKey: string;
  settled: boolean;
  navigationChangedRef: RefObject<boolean>;
  launchAppPath?: string | null;
  sharedTerminalScopeId?: string | null;
  apps: readonly { name: string; path: string }[];
  dockXOffset: number;
  focusCanvasWindow: (id: string) => void;
  openAppOrFocus: (path: string, name: string) => void;
}) {
  // react-doctor-disable-next-line react-doctor/rerender-lazy-ref-init -- bounded Map lookups that must reflect the entry at mount
  const launchPathConsumedRef = useRef<string | null>(consumedStartups.get(entryKey)?.launch ?? null);
  // react-doctor-disable-next-line react-doctor/rerender-lazy-ref-init -- see above
  const startupRef = useRef({ entryKey, consumed: consumedStartups.get(entryKey)?.chat ?? false });
  const modeHydrated = useDesktopMode((state) => state._hydrated);
  useEffect(() => {
    if (startupRef.current.entryKey === entryKey) return;
    startupRef.current = { entryKey, consumed: false };
    launchPathConsumedRef.current = null;
  }, [entryKey]);
  const wmOpenWindow = useWindowManager((s) => s.openWindow);
  const wmRestoreAndFocusWindow = useWindowManager((s) => s.restoreAndFocusWindow);
  useEffect(() => {
    // Explicit entry requests remain authoritative after early navigation;
    // the navigation guard applies only to the automatic Chat launch below.
    if (!settled || !modeHydrated || !launchAppPath) return;
    const launchRequestKey = sharedTerminalScopeId
      ? `${launchAppPath}?sharedScope=${encodeURIComponent(sharedTerminalScopeId)}`
      : launchAppPath;
    if (launchPathConsumedRef.current === launchRequestKey) return;
    if (sharedTerminalScopeId) {
      launchPathConsumedRef.current = launchRequestKey;
      rememberStartup(entryKey, { launch: launchRequestKey });
      const existing = useWindowManager.getState().windows.find((windowRecord) => (
        windowRecord.path === "__terminal__"
        && windowRecord.sharedTerminalScopeId === sharedTerminalScopeId
      ));
      if (existing) {
        wmRestoreAndFocusWindow(existing.id);
        focusCanvasWindow(existing.id);
      } else {
        wmOpenWindow("Shared Terminal", "__terminal__", dockXOffset, {
          terminalPersistence: "ephemeral",
          sharedTerminalScopeId,
        });
        requestAnimationFrame(() => {
          const opened = useWindowManager.getState().windows.find((windowRecord) => (
            windowRecord.path === "__terminal__"
            && windowRecord.sharedTerminalScopeId === sharedTerminalScopeId
          ));
          if (opened) focusCanvasWindow(opened.id);
        });
      }
      return;
    }
    const match = apps.find((app) => app.path === launchAppPath);
    if (!match) return;
    launchPathConsumedRef.current = launchRequestKey;
    rememberStartup(entryKey, { launch: launchRequestKey });
    openAppOrFocus(match.path, match.name);
  }, [entryKey, modeHydrated, settled, navigationChangedRef, apps, dockXOffset, focusCanvasWindow, launchAppPath, openAppOrFocus,
    sharedTerminalScopeId, wmOpenWindow, wmRestoreAndFocusWindow]);

  useEffect(() => {
    const startup = startupRef.current;
    if (!settled || !modeHydrated || startup.consumed) return;
    const open = shouldOpenChatOnStartup({
      settled, consumed: startup.consumed,
      explicitLaunch: Boolean(launchAppPath || sharedTerminalScopeId) || isPreVpsBillingSetupRoute(),
      navigationChanged: navigationChangedRef.current,
      chatOpen: useWindowManager.getState().windows.some((w) => w.path === "__chat__"),
    });
    startup.consumed = true;
    rememberStartup(entryKey, { chat: true });
    if (open) openAppOrFocus("__chat__", "Chat");
  }, [entryKey, modeHydrated, settled, launchAppPath, sharedTerminalScopeId, navigationChangedRef, openAppOrFocus]);
}
