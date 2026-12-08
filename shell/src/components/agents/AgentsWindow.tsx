"use client";

import { toast } from "sonner";
import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { openWebAgentTerminal } from "@/lib/agent-terminal-open";
import { getShellMatrixClient } from "@/lib/matrix-client";
import { webAgentsInbox } from "./shared";

// D63: open on the row's computer (`context.computerId` is its inventory runtime slot). Another computer is a
// navigation to its authorized gateway path with a terminal handoff, never this document's open event.
const open: InboxOpenHandler = (target, context) => {
  if (target.kind !== "terminal" && target.kind !== "approval") return;
  void openWebAgentTerminal(target, context.computerId, {
    computers: getShellMatrixClient().computers,
    navigate: (url) => window.location.assign(url),
    currentSlot: new URLSearchParams(window.location.search).get("runtime") ?? "primary",
    onError: () => toast.error("Couldn't open that terminal."),
  });
};

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow() {
  return <div className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    <AgentsPage store={webAgentsInbox.store()} onOpen={open} device="web" />
  </div>;
}
