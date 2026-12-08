"use client";

import { useEffect, useMemo } from "react";
import { AgentsPage, createAgentsClient, createAgentsInboxStore, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { getGatewayUrl } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { openTerminalSession } from "@/lib/terminal-session-open";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

/**
 * `__agents__` built-in for Web Desktop and Web Canvas (spec 2782 surface matrix).
 * This computer only until WS-3's multi-computer store lands.
 */
export function AgentsWindow() {
  const store = useMemo(() => createAgentsInboxStore({
    computers: [{
      computerId: "this",
      name: "This computer",
      client: createAgentsClient({
        request: (path, init) => fetch(`${getGatewayUrl()}${path}`, { ...init, credentials: "include", signal: init.signal ?? AbortSignal.timeout(10_000) }),
        socketUrl: (path) => buildAuthenticatedWebSocketUrl(path),
      }),
    }],
  }), []);
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  return <div className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    <AgentsPage store={store} onOpen={open} device="web" />
  </div>;
}
