import { useSyncExternalStore } from "react";
import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { studioHost, tabSurfaces, useRegistry, useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { openAgentTerminal } from "./open-agent-terminal";
import { desktopAgentsInbox, desktopAgentsSource } from "./shared";

import { rabbitInventoryCount } from "@matrix-os/ui/rabbits";
import RabbitsTab, { useDesktopRabbitsSource } from "../rabbits/RabbitsTab";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { MISSION_CONTROL_FLAG, MissionControlSurface } from "@matrix-os/ui/mission-control";

type PageProps = React.ComponentProps<typeof AgentsPage>;

const open: InboxOpenHandler = (target, context) => {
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

/** The Agents tab in Electron Desktop (spec 2782; Electron is the visual reference). */
export default function AgentsTab({ onBack }: { onBack?: () => void } = {}) {
  const generation = useAgentsSourceGeneration(desktopAgentsSource);
  const flag = useDesktopFlagLookup();
  const canOpenComputers = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
  const openComputers = () => studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
  // Re-render on a computer switch so the page reads the rebuilt store.
  const scope = useSyncExternalStore(useConnection.subscribe, () => `${useConnection.getState().platformHost}|${useConnection.getState().runtimeSlot}`);
  const props: PageProps = {
    store: desktopAgentsInbox.store(), onOpen: open, device: "electron",
    onOpenComputers: canOpenComputers ? openComputers : undefined, onBack,
    // Figma 90.1: mission control's Board is an Agents tab, reachable with a click.
    ...(flag(MISSION_CONTROL_FLAG) ? { board: { count: null, content: <MissionControlSurface /> } } : {}),
  };
  return <div key={`${scope}|${generation}`} className="h-full overflow-hidden" style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}>
    {flag("studio_v2_rabbits") ? <AgentsWithRabbits {...props} /> : <AgentsPage {...props} />}
  </div>;
}
