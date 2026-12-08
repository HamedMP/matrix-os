import { useSyncExternalStore } from "react";
import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { rabbitInventoryCount } from "@matrix-os/ui/rabbits";
import { useConnection } from "../../stores/connection";
import { openTerminalSession } from "../mission-control/navigation-roots";
import RabbitsTab, { useDesktopRabbitsSource } from "../rabbits/RabbitsTab";
import { useDesktopFlagLookup } from "../studio/use-desktop-studio-flags";
import { desktopAgentsInbox } from "./shared";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal" || target.kind === "approval") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

function AgentsWithRabbits() {
  const source = useDesktopRabbitsSource();
  const badge = rabbitInventoryCount(source.inventory);
  return <AgentsPage store={desktopAgentsInbox.store()} onOpen={open} device="electron" rabbits={{
    count: badge.state === "ready" || badge.state === "partial" ? badge.count : null,
    content: <RabbitsTab source={source} navigation="none" />,
  }} />;
}

/** The Agents tab in Electron Desktop (spec 2782; Electron is the visual reference). */
export default function AgentsTab() {
  // Re-render on a computer switch so the page reads the rebuilt store.
  const scope = useSyncExternalStore(useConnection.subscribe, () => `${useConnection.getState().platformHost}|${useConnection.getState().runtimeSlot}`);
  const flag = useDesktopFlagLookup();
  return <div key={scope} className="h-full overflow-hidden">
    {flag("studio_v2_rabbits") ? <AgentsWithRabbits /> : <AgentsPage store={desktopAgentsInbox.store()} onOpen={open} device="electron" />}
  </div>;
}
