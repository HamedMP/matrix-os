"use client";

import { useCallback, useEffect, useMemo } from "react";
import { BrowserApp, createBrowserAgentTabsClient, FollowedRunGate, useBrowserTabRuns, type BrowserAppPersistence, type BrowserComputer } from "@matrix-os/ui/browser-app";
import { boundBrowserRunsClient, dismissBrowserNotice, useBrowserNotice, useBrowserRunsClient, useBrowserViewConnector } from "@matrix-os/ui/browser-runs";
import { useWs9Flags } from "@matrix-os/ui/desktop";
import { REMOTE_BROWSER_PATHS } from "@matrix-os/contracts";
import { getGatewayUrl } from "@/lib/gateway";
import { useSocket } from "@/hooks/useSocket";
import { useWindowManager } from "@/hooks/useWindowManager";
import { RemoteBrowserView } from "../RemoteBrowserView";
import { ShellNotificationCard } from "../ShellNotificationCard";
import { ShellNotificationPortal } from "../ShellNotificationPortal";
import type { BuiltinSurfaceProps } from "../desktop/ws9-builtins";

const STORAGE_PREFIX = "matrix.ws9.browser.tabs.v1:";

function storageFor(gatewayUrl: string): BrowserAppPersistence {
  const key = `${STORAGE_PREFIX}${gatewayUrl}`;
  return {
    load() {
      try {
        const raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch (error: unknown) {
        console.warn("[browser] Saved tabs unreadable:", error instanceof Error ? error.name : "UnknownError");
        return null;
      }
    },
    save(state) {
      try {
        window.localStorage.setItem(key, JSON.stringify(state));
      } catch (error: unknown) {
        console.warn("[browser] Tabs not saved:", error instanceof Error ? error.name : "UnknownError");
      }
    },
  };
}

const NOTICE_MS = 8_000;

/** The Browser's notices (an Open in Browser page that couldn't open) in the shared shell notification stack, 8 s each. */
function BrowserNoticeToast() {
  const notice = useBrowserNotice();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => dismissBrowserNotice(notice.seq), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  return (
    <ShellNotificationPortal>
      <ShellNotificationCard role="status" aria-label={notice.message}
        className="flex !w-auto items-center rounded-xl border bg-popover px-4 py-2 text-sm text-popover-foreground shadow-lg">
        {notice.message}
      </ShellNotificationCard>
    </ShellNotificationPortal>
  );
}

/**
 * `__browser__` on Web Desktop and Web Canvas (spec 2787 C1). With
 * `studio_v2_ws9` on it is the WS-9 Browser app (streamed tabs, PE-1);
 * otherwise today's streamed browser view.
 */
// swarm-stub: useStudioComputers() from WS-3 — Web lists this computer only.
export function WebBrowserApp(props: BuiltinSurfaceProps) {
  const gatewayUrl = getGatewayUrl();
  const { connected } = useSocket();
  const loadFlags = useCallback(async () => {
    const response = await fetch(`${gatewayUrl}/api/ws9/flags`, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`ws9 flags ${response.status}`);
    return response.json() as Promise<unknown>;
  }, [gatewayUrl]);
  const flags = useWs9Flags(gatewayUrl, loadFlags);
  const computers = useMemo<BrowserComputer[]>(() => [{
    id: "computer:main",
    name: "Main computer",
    kind: "cloud",
    status: connected ? "online" : "offline",
    streamed: true,
  }], [connected]);
  const persistence = useMemo(() => storageFor(gatewayUrl), [gatewayUrl]);
  // C4: the computer's agent tabs (its Chrome is what the streamed view shows).
  const agentTabsClient = useMemo(() => createBrowserAgentTabsClient(gatewayUrl), [gatewayUrl]);
  const agentTabsFor = useCallback(() => agentTabsClient, [agentTabsClient]);
  // Section 84: the run driving this computer's window, only from a host-bound gateway client (never the fixture).
  const { client: runsClient } = useBrowserRunsClient();
  const openStream = useMemo(() => runsClient?.openStream?.bind(runsClient), [runsClient]);
  const viewConnector = useBrowserViewConnector();
  const tabRuns = useBrowserTabRuns(boundBrowserRunsClient());
  // Web lists this gateway's computer only; its runs are recorded under the runtime slot's Studio id
  // (computer:<slot>), not the Browser's persisted "computer:main", so match this gateway's run.
  const browserRunFor = () => tabRuns.runFor(null);
  const openCloudDesktop = () => useWindowManager.getState().openWindow("Cloud desktop", REMOTE_BROWSER_PATHS.desktop, 0);

  // 84.4 / 20.3, as on Electron: a run card's Open window or Take control names its run (focusBrowserRun) and the
  // Browser shows that run's window, the owner's tabs kept underneath until "Back to your tabs".
  return (
    <FollowedRunGate client={runsClient} openStream={openStream} connect={viewConnector}>{(covered) => !flags?.studio_v2_ws9
      ? <RemoteBrowserView key={`${gatewayUrl}:browser`} surface="browser" active={props.active && !covered} onOpenCloudDesktop={openCloudDesktop} />
      : (
    <>
    <BrowserNoticeToast />
    <BrowserApp
      platform="web"
      computers={computers}
      persistence={persistence}
      agentTabsFor={agentTabsFor}
      browserRunFor={browserRunFor}
      active={props.active && !covered}
      renderStreamed={(_computer, active) => (
        <RemoteBrowserView key={`${gatewayUrl}:browser`} surface="browser" active={active} onOpenCloudDesktop={openCloudDesktop} />
      )}
    />
    </>
      )}</FollowedRunGate>
  );
}
