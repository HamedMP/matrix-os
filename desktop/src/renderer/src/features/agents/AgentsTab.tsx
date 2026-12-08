import { useSyncExternalStore } from "react";
import { AgentsPage, type InboxOpenHandler } from "@matrix-os/ui/agents";
import { useConnection } from "../../stores/connection";
import { openAgentTerminal } from "./open-agent-terminal";
import { useAgentsSourceGeneration } from "@matrix-os/ui/studio";
import { desktopAgentsInbox, desktopAgentsSource } from "./shared";

// D63: open on the row's computer (`context.computerId` is its inventory runtime slot), switching first if needed.
const open: InboxOpenHandler = (target, context) => {
  if (target.kind === "terminal" || target.kind === "approval") void openAgentTerminal(target, context.computerId);
};

/** The Agents tab in Electron Desktop (spec 2782; Electron is the visual reference). */
export default function AgentsTab() {
  // Re-render on a computer switch so the page reads the rebuilt store.
  const scope = useSyncExternalStore(useConnection.subscribe, () => `${useConnection.getState().platformHost}|${useConnection.getState().runtimeSlot}`);
  // D63: the inventory rebuilds the store when it arrives or the owner changes.
  const generation = useAgentsSourceGeneration(desktopAgentsSource);
  return <div key={`${scope}|${generation}`} className="h-full overflow-hidden" style={{ background: "var(--bg-surface)", color: "var(--text-primary)" }}>
    <AgentsPage store={desktopAgentsInbox.store()} onOpen={open} device="electron" />
  </div>;
}
