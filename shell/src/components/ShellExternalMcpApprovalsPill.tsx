"use client";

import { ExternalMcpApprovalsIndicator, ExternalMcpApprovalsPanel } from "@matrix-os/ui";
import type { SettingsSectionId } from "@/components/Settings";
import { useShellExternalMcpApprovals } from "@/lib/external-mcp-approvals";

/** Opens the Settings page for pending external MCP writes. */
export function ShellExternalMcpApprovalsPill({ openSettings }: { openSettings: (section: SettingsSectionId) => void }) {
  return <ExternalMcpApprovalsIndicator transport={useShellExternalMcpApprovals()} onOpen={() => openSettings("mcp")} />;
}

/** Settings → Integrations section for the same owner routes. */
export function ShellExternalMcpApprovalsSection() {
  return <div className="border-t border-border/60 pt-8"><ExternalMcpApprovalsPanel transport={useShellExternalMcpApprovals()} /></div>;
}
