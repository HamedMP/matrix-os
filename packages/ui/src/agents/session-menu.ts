import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { nodeAttention } from "./nodes-model.js";

export type SessionMenuAction = "open_tab" | "open_side" | "rename" | "pin" | "fork" | "copy_resume" | "share" | "stop" | "archive" | "delete";
export interface SessionMenuItem { action: SessionMenuAction; label: string; destructive?: boolean }

/**
 * SES-1 (L10.2) order: Open in new tab, Open to the side, Rename, Pin, Fork session,
 * Copy resume command, Share read-only link…, then Stop agent, Archive, Delete. Items
 * whose interface is absent (Fork: WS-5, Share: WS-11) are hidden, not disabled; a
 * finished session has no Stop. A needs-you session puts Open first (it already is).
 */
export function sessionMenu(node: AgentNode, available: { fork?: boolean; share?: boolean; resumeCommand?: boolean } = {}): SessionMenuItem[][] {
  const running = node.state === "live" || node.state === "starting";
  const top: SessionMenuItem[] = [
    { action: "open_tab", label: nodeAttention(node) === "needs_you" ? "Open (needs you)" : "Open in new tab" },
    { action: "open_side", label: "Open to the side" },
    { action: "rename", label: "Rename" },
    { action: "pin", label: node.pinned ? "Unpin" : "Pin" },
    ...(available.fork ? [{ action: "fork" as const, label: "Fork session" }] : []),
    ...(available.resumeCommand ? [{ action: "copy_resume" as const, label: "Copy resume command" }] : []),
    ...(available.share ? [{ action: "share" as const, label: "Share read-only link…" }] : []),
  ];
  const bottom: SessionMenuItem[] = [
    ...(running ? [{ action: "stop" as const, label: "Stop agent", destructive: true }] : []),
    { action: "archive", label: "Archive" },
    { action: "delete", label: "Delete", destructive: true },
  ];
  return [top, bottom];
}
