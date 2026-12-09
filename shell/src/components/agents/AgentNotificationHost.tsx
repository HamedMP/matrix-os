"use client";

import { AgentToastCard, approvalFor, inboxRowKey, resolveOpenTarget, useAgentToasts } from "@matrix-os/ui/agents";
import { studioHost } from "@matrix-os/ui/studio";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { ShellNotificationPortal } from "../ShellNotificationPortal";
import { webAgentsInbox } from "./shared";

/** Web's adapter for agent toasts: the shared card in the one shell notification host (INB-9, 34.5). */
export function AgentNotificationHost() {
  const store = webAgentsInbox.store();
  const { toasts, needsYou, dismiss } = useAgentToasts(store);
  if (toasts.length === 0) return null;
  return <ShellNotificationPortal>
    {toasts.map((row) => <AgentToastCard store={store} key={inboxRowKey(row)} row={row} needsYou={needsYou}
      approval={approvalFor(store, row, "web")}
      onOpen={() => {
        const target = resolveOpenTarget(store, row.computerId, row.item.target);
        if (target.kind === "terminal" || target.kind === "approval") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
        dismiss(row);
      }}
      onOpenInbox={() => studioHost.host.openTab({ kind: "builtin", computerId: "computer:primary", path: "__agents__" }, { title: "Agents", focus: true })}
      onDismiss={() => dismiss(row)} />)}
  </ShellNotificationPortal>;
}
