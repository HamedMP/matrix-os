import { useMemo } from "react";
import { McpApprovalsCard } from "@matrix-os/ui/mcp-settings";
import { studioPreferenceClient, type MainGatewayJson } from "@matrix-os/ui/settings";
import { useConnection } from "../../stores/connection";

/**
 * Figma 3g.19 Approvals on Electron: the owner's MCP approval policy on the Main gateway (WS-15 f6ac8ae4ff), through
 * the primary session even while the window shows another runtime.
 */
export default function DesktopMcpApprovals() {
  const api = useConnection((state) => state.api);
  const authGeneration = useConnection((state) => state.authGeneration);
  const client = useMemo(() => {
    if (!api) return null;
    const main = api.forSession({ runtimeSlot: "primary", authGeneration });
    const json: MainGatewayJson = (path, init) => init.method === "GET"
      ? main.get(path, { cache: "no-store" })
      : main.put(path, init.body);
    return studioPreferenceClient(json, "mcp-approvals");
  }, [api, authGeneration]);
  return client ? <McpApprovalsCard key={authGeneration} load={client.load} save={client.save} /> : null;
}
