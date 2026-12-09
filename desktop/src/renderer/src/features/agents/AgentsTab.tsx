import { useSyncExternalStore } from "react";
import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { studioHost, tabSurfaces, useRegistry } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { openTerminalSession } from "../mission-control/navigation-roots";
import { desktopAgentsInbox } from "./shared";

const open: InboxOpenHandler = (target) => {
  if (target.kind === "terminal" || target.kind === "approval") openTerminalSession(`${target.workspaceId}:${target.tabId}`);
};

/** The Agents tab in Electron Desktop (spec 2782; Electron is the visual reference). */
export default function AgentsTab() {
  const canOpenComputers = useRegistry(tabSurfaces).some(surface => surface.path === "__computers__");
  const openComputers = () => studioHost.host.openTab({ kind: "builtin", computerId: "local", path: "__computers__" }, { title: "Computers", focus: true });
  // Re-render on a computer switch so the page reads the rebuilt store.
  const scope = useSyncExternalStore(useConnection.subscribe, () => `${useConnection.getState().platformHost}|${useConnection.getState().runtimeSlot}`);
  return <div key={scope} className="h-full overflow-hidden" style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}>
    <AgentsPage store={desktopAgentsInbox.store()} onOpen={open} device="electron" onOpenComputers={canOpenComputers ? openComputers : undefined} />
  </div>;
}
