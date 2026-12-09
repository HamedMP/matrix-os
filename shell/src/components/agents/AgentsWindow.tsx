"use client";

import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { studioHost, tabSurfaces, useRegistry, useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { useBuiltinSurface } from "../desktop/ws9-builtins";
import { useWindowManager } from "@/hooks/useWindowManager";
import { openWebAgentRow } from "./open-web-agent-row";
import { webAgentsInbox, webAgentsSource } from "./shared";

import { rabbitInventoryCount } from "@matrix-os/ui/rabbits";
import { ShellRabbitsTab, useShellRabbitsSource } from "../rabbits/RabbitsTab";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";

type PageProps = React.ComponentProps<typeof AgentsPage>;

const open: InboxOpenHandler = (target, context) => {
  if (target.kind === "terminal" || target.kind === "approval") openWebAgentRow(target, context.computerId);
};

function AgentsWithRabbits(props: PageProps) {
  const source = useShellRabbitsSource();
  const badge = rabbitInventoryCount(source.inventory);
  return <AgentsPage {...props} rabbits={{
    count: badge.state === "ready" || badge.state === "partial" ? badge.count : null,
    content: <ShellRabbitsTab source={source} navigation="none" studio />,
  }} />;
}

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow({ windowId }: { windowId?: string; tabId?: string } = {}) {
<<<<<<< HEAD
  const generation = useAgentsSourceGeneration(webAgentsSource);
  const flag = useShellFlagLookup();
  const canOpenComputers = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
=======
  const tabRegistered = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
  const windowSurface = useBuiltinSurface("__computers__");
  const canOpenComputers = windowId === undefined ? tabRegistered : Boolean(windowSurface);
>>>>>>> 2480a0a001 (fix(agents): route cycle reviews and scope window actions (ENG-760))
  const openComputers = () => {
    if (windowId !== undefined) useWindowManager.getState().openWindow("Computers", "__computers__", 0);
    else studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
  };
  const props: PageProps = {
    store: webAgentsInbox.store(), onOpen: open, device: "web",
    onOpenComputers: canOpenComputers ? openComputers : undefined, windowTitled: windowId !== undefined,
  };
  return <div key={generation} className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    {flag("studio_v2_rabbits") ? <AgentsWithRabbits {...props} /> : <AgentsPage {...props} />}
  </div>;
}
