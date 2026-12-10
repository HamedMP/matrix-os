import { useSyncExternalStore } from "react";
import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { studioHost, tabSurfaces, useRegistry, useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { activateStudioTab, openNewStudioTerminal } from "../studio/studio-actions";
import { openAgentChat, openAgentTerminal } from "./open-agent-terminal";
import { desktopAgentsInbox, desktopAgentsSource } from "./shared";

import { browserRunsEnabled } from "@matrix-os/ui/browser-runs";
import { rabbitInventoryCount } from "@matrix-os/ui/rabbits";
import RabbitsTab, { useDesktopRabbitsSource } from "../rabbits/RabbitsTab";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { MISSION_CONTROL_FLAG, MissionBoardPanel, MissionRunningPanel, useMissionBoardCount } from "@matrix-os/ui/mission-control";

type PageProps = React.ComponentProps<typeof AgentsPage>;

/** How an agent row opens on this host (its terminal, on its own computer); also the Swarm tab's. */
export const openAgentsTarget: InboxOpenHandler = (target, context) => {
  if (target.kind === "chat") {
    void openAgentChat(target.chatId, context.computerId, chatId => {
      const id = useTabs.getState().openTab({ kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false });
      activateStudioTab(id);
    });
  }
  if (target.kind === "terminal" || target.kind === "approval") void openAgentTerminal(target, context.computerId);
};

function AgentsWithRabbits(props: PageProps) {
  const source = useDesktopRabbitsSource();
  const badge = rabbitInventoryCount(source.inventory);
  return <AgentsPage {...props} rabbits={{
    count: badge.state === "ready" || badge.state === "partial" ? badge.count : null,
    content: <RabbitsTab source={source} navigation="none" />,
  }} />;
}

/** Fleet capacity on Running (85.10) and the Board tab with its goal count (90.1). */
function WithMissionControl({ props, render }: { props: PageProps; render(props: PageProps): React.ReactNode }) {
  const count = useMissionBoardCount();
  return <>{render({
    ...props,
    runningMission: <MissionRunningPanel />,
    board: { count, content: <MissionBoardPanel onNewChat={newBoardChat} onNewTerminal={newBoardTerminal} /> },
  })}</>;
}

/** The empty Board (Figma 85.13): New chat opens a draft and New terminal a session, as Studio's own New… does. */
function newBoardChat() {
  useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false, chatView: "draft" });
  const id = useTabs.getState().activeTabId;
  if (id) activateStudioTab(id);
}

function newBoardTerminal() { void openNewStudioTerminal(); }

/** The Agents tab in Electron Desktop (spec 2782; Electron is the visual reference). */
export default function AgentsTab({ onBack }: { onBack?: () => void } = {}) {
  const generation = useAgentsSourceGeneration(desktopAgentsSource);
  const flag = useDesktopFlagLookup();
  const canOpenComputers = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
  const openComputers = () => studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
  // Re-render on a computer switch so the page reads the rebuilt store.
  const scope = useSyncExternalStore(useConnection.subscribe, () => `${useConnection.getState().platformHost}|${useConnection.getState().runtimeSlot}`);
  const props: PageProps = {
    runningSources: browserRunsEnabled(flag),
    store: desktopAgentsInbox.store(), onOpen: openAgentsTarget, device: "electron",
    onOpenComputers: canOpenComputers ? openComputers : undefined, onBack,
  };
  const page = (next: PageProps) => (flag("studio_v2_rabbits") ? <AgentsWithRabbits {...next} /> : <AgentsPage {...next} />);
  return <div key={`${scope}|${generation}`} className="h-full overflow-hidden" style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}>
    {flag(MISSION_CONTROL_FLAG) ? <WithMissionControl props={props} render={page} /> : page(props)}
  </div>;
}
