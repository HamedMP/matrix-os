"use client";

import { AgentToastCard, SidebarAgentArchive, approvalFor, inboxRowKey, resolveOpenTarget, useAgentToasts } from "@matrix-os/ui/agents";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { studioHost, useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { readWebReportedAgentTitle } from "../studio/web-terminal-row-menu";
import { openWebAgentRow } from "./open-web-agent-row";
import { ShellNotificationPortal } from "../ShellNotificationPortal";
import { webAgentsInbox, webAgentsSource } from "./shared";

/** Web's adapter for agent toasts: the shared card in the one shell notification host (INB-9, 34.5). */
function Toasts() {
  const store = webAgentsInbox.store();
  const { toasts, needsYou, dismiss } = useAgentToasts(store);
  if (toasts.length === 0) return null;
  return <ShellNotificationPortal>
    {toasts.map((row) => <AgentToastCard store={store} key={inboxRowKey(row)} row={row} needsYou={needsYou}
      approval={approvalFor(store, row, "web")}
      onOpen={() => {
        const target = resolveOpenTarget(store, row.computerId, row.item.target);
        // D63: a toast from another computer opens on that computer.
        if (target.kind === "terminal" || target.kind === "approval") openWebAgentRow(target, row.computerId);
        dismiss(row);
      }}
      onOpenInbox={() => studioHost.host.openTab({ kind: "builtin", computerId: "computer:primary", path: "__agents__" }, { title: "Agents", focus: true })}
      onDismiss={() => dismiss(row)} />)}
  </ShellNotificationPortal>;
}

/** Remounts when the inventory rebuilds the shared store, so the queue reads the current computers. */
export function AgentNotificationHost() {
  const generation = useAgentsSourceGeneration(webAgentsSource);
  return <><Toasts key={generation} />
    {typeof window !== "undefined" && <SidebarAgentArchive key={`archive:${generation}`} store={webAgentsInbox.store()}
      rowComputerId="computer:primary" runtimeSlot={currentDocumentSlot()} readReportedAgentTitle={readWebReportedAgentTitle} />}</>;
}
