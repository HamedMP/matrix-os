import { useEffect, useMemo } from "react";
import { AgentsPage, createAgentsClient, createAgentsInboxStore, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { buildGatewayUrl } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { openTerminalSession } from "../mission-control/navigation-roots";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

/** Same origin and runtime selection as the kernel `/ws` socket (see terminal-agent-events). */
function socketUrl(baseUrl: string, path: string, runtimeSlot: string): string {
  const url = `${baseUrl.replace(/\/+$/, "").replace(/^http/, "ws")}${path}`;
  if (runtimeSlot === "primary") return url;
  return `${url}${url.includes("?") ? "&" : "?"}runtime=${encodeURIComponent(runtimeSlot)}`;
}

/**
 * The Agents tab in Electron Desktop (spec 2782, Electron is the visual reference).
 * One store per selected computer; a runtime switch builds a fresh one.
 */
export default function AgentsTab() {
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const store = useMemo(() => createAgentsInboxStore({
    computers: [{
      computerId: runtimeSlot,
      name: "This computer",
      client: createAgentsClient({
        request: (path, init) => fetch(buildGatewayUrl(platformHost, path, runtimeSlot), { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) }),
        socketUrl: (path) => socketUrl(platformHost, path, runtimeSlot),
      }),
    }],
  }), [platformHost, runtimeSlot]);
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  return <div className="h-full overflow-hidden" style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}>
    <AgentsPage store={store} onOpen={open} device="electron" />
  </div>;
}
