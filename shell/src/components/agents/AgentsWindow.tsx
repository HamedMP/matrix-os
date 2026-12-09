"use client";

import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { studioHost, tabSurfaces, useRegistry } from "@matrix-os/ui/studio";
import { useBuiltinSurface } from "../desktop/ws9-builtins";
import { useWindowManager } from "@/hooks/useWindowManager";
import { openTerminalSession } from "@/lib/terminal-session-open";
import { webAgentsInbox } from "./shared";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal" || target.kind === "approval") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow({ windowId }: { windowId?: string; tabId?: string } = {}) {
  const tabRegistered = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
  const windowSurface = useBuiltinSurface("__computers__");
  const canOpenComputers = windowId === undefined ? tabRegistered : Boolean(windowSurface);
  const openComputers = () => {
    if (windowId !== undefined) useWindowManager.getState().openWindow("Computers", "__computers__", 0);
    else studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
  };
  return <div className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    <AgentsPage store={webAgentsInbox.store()} onOpen={open} device="web" onOpenComputers={canOpenComputers ? openComputers : undefined} windowTitled={windowId !== undefined} />
  </div>;
}
