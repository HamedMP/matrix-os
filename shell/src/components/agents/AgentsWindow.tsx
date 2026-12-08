"use client";

import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { rabbitInventoryCount } from "@matrix-os/ui/rabbits";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { ShellRabbitsTab, useShellRabbitsSource } from "../rabbits/RabbitsTab";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { webAgentsInbox } from "./shared";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal" || target.kind === "approval") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

function AgentsWithRabbits() {
  const source = useShellRabbitsSource();
  const badge = rabbitInventoryCount(source.inventory);
  return <AgentsPage store={webAgentsInbox.store()} onOpen={open} device="web" rabbits={{
    count: badge.state === "ready" || badge.state === "partial" ? badge.count : null,
    content: <ShellRabbitsTab source={source} navigation="none" studio />,
  }} />;
}

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow() {
  const flag = useShellFlagLookup();
  return <div className="h-full overflow-hidden">
    {flag("studio_v2_rabbits") ? <AgentsWithRabbits /> : <AgentsPage store={webAgentsInbox.store()} onOpen={open} device="web" />}
  </div>;
}
