"use client";

import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { openWebAgentRow } from "./open-web-agent-row";
import { webAgentsInbox, webAgentsSource } from "./shared";

// D63: open on the row's computer (`context.computerId` is its inventory runtime slot).
const open: InboxOpenHandler = (target, context) => {
  if (target.kind === "terminal" || target.kind === "approval") openWebAgentRow(target, context.computerId);
};

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow() {
  // The inventory rebuilds the store when it arrives.
  const generation = useAgentsSourceGeneration(webAgentsSource);
  return <div key={generation} className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    <AgentsPage store={webAgentsInbox.store()} onOpen={open} device="web" />
  </div>;
}
