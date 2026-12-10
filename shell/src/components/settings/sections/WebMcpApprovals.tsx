"use client";
import { useMemo } from "react";
import { McpApprovalsCard } from "@matrix-os/ui/mcp-settings";
import { studioPreferenceClient } from "@matrix-os/ui/settings";
import { useMainGatewayJson } from "@/lib/main-gateway";

const unavailable = async (): Promise<never> => { throw Object.assign(new Error("Main computer unavailable"), { status: 403 }); };

/** Figma 3g.19 Approvals on Web: the owner's MCP approval policy on the Main gateway (WS-15 f6ac8ae4ff). */
export function WebMcpApprovals() {
  const { primary, json } = useMainGatewayJson();
  const client = useMemo(() => json ? studioPreferenceClient(json, "mcp-approvals") : null, [json]);
  if (primary.status === "loading") return null;
  // No resolvable Main computer reads as unavailable, like a refused session.
  return client
    ? <McpApprovalsCard key="main" load={client.load} save={client.save} />
    : <McpApprovalsCard key="none" load={unavailable} save={unavailable} />;
}
