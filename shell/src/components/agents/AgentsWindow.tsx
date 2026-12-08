"use client";

import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { webAgentsInbox } from "./shared";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal" || target.kind === "approval") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow({ windowId }: { windowId?: string; tabId?: string } = {}) {
  return <div className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    <AgentsPage store={webAgentsInbox.store()} onOpen={open} device="web" windowTitled={windowId !== undefined} />
  </div>;
}
