"use client";

import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { studioHost, tabSurfaces, useRegistry, useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { useBuiltinSurface } from "../desktop/ws9-builtins";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useCommandStore } from "@/stores/commands";
import { openNewWebTerminal } from "../studio/use-web-studio-terminals";
import { useOpenWebAgentChat } from "./web-agent-chat";
import { openWebAgentRow } from "./open-web-agent-row";
import { webAgentsInbox, webAgentsSource } from "./shared";

import { browserRunsEnabled } from "@matrix-os/ui/browser-runs";
import { rabbitInventoryCount } from "@matrix-os/ui/rabbits";
import { ShellRabbitsTab, useShellRabbitsSource } from "../rabbits/RabbitsTab";
import { useShellFlagLookup } from "../studio/use-shell-studio-flags";
import { MISSION_CONTROL_FLAG, MissionBoardPanel, MissionRunningPanel, useMissionBoardCount } from "@matrix-os/ui/mission-control";

type PageProps = React.ComponentProps<typeof AgentsPage>;

/** How an agent row opens on this host (its terminal, on its own computer); also the Swarm tab's. */
export const openAgentsTarget: InboxOpenHandler = (target, context) => {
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

/** Fleet capacity on Running (85.10) and the Board tab with its goal count (90.1). */
function WithMissionControl({ props, render }: { props: PageProps; render(props: PageProps): React.ReactNode }) {
  const count = useMissionBoardCount();
  // The empty Board (Figma 85.13) offers New chat / New terminal, run as the shell's own actions do.
  const newChat = useCommandStore((state) => state.commands.get("action:new-chat"));
  const onNewChat = newChat ? () => {
    void newChat.execute();
    studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__chat__" }, { title: "Chat", focus: true });
  } : undefined;
  return <>{render({
    ...props,
    runningMission: <MissionRunningPanel />,
    board: { count, content: <MissionBoardPanel onNewChat={onNewChat} onNewTerminal={openNewWebTerminal} /> },
  })}</>;
}

/** `__agents__` for Web Desktop and Web Canvas windows and the Studio tab (spec 2782 surface matrix). */
export function AgentsWindow({ windowId, onBack }: { windowId?: string; tabId?: string; /** Full-page mode: return to the app. */ onBack?: () => void } = {}) {
  const generation = useAgentsSourceGeneration(webAgentsSource);
  const flag = useShellFlagLookup();
  const openChat = useOpenWebAgentChat();
  const tabRegistered = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
  const windowSurface = useBuiltinSurface("__computers__");
  const canOpenComputers = windowId === undefined ? tabRegistered : Boolean(windowSurface);
  const openComputers = () => {
    if (windowId !== undefined) useWindowManager.getState().openWindow("Computers", "__computers__", 0);
    else studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
  };
  const props: PageProps = {
    runningSources: browserRunsEnabled(flag),
    store: webAgentsInbox.store(), device: "web",
    onOpen: (target, context) => target.kind === "chat" ? openChat(target.chatId, context.computerId) : openAgentsTarget(target, context),
    onOpenComputers: canOpenComputers ? openComputers : undefined, windowTitled: windowId !== undefined, onBack,
  };
  const page = (next: PageProps) => (flag("studio_v2_rabbits") ? <AgentsWithRabbits {...next} /> : <AgentsPage {...next} />);
  return <div key={generation} className="h-full overflow-hidden" style={{ background: "var(--bg-surface, var(--background))", color: "var(--text-primary, var(--foreground))" }}>
    {flag(MISSION_CONTROL_FLAG) ? <WithMissionControl props={props} render={page} /> : page(props)}
  </div>;
}
