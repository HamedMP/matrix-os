import { TestsCiTab } from "@matrix-os/ui/agents";
import type { RightPanelContext } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { desktopAgentsInbox } from "./shared";

/** The selected runtime's gateway; WS-3's computers store maps `context.computerId` once it lands. */
const client = () => desktopAgentsInbox.store().clientFor(useConnection.getState().runtimeSlot);

/** Tests & CI right-panel tab (83.8) on Electron Desktop. */
export default function TestsCiPanel({ context }: { context: RightPanelContext }) {
  return <TestsCiTab context={context} client={client} />;
}
