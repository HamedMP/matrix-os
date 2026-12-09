import { StudioTestsCiPanel } from "@matrix-os/ui/agents";
import type { RightPanelContext } from "@matrix-os/ui/studio";
import { desktopAgentsInbox, desktopAgentsSource } from "./shared";

/** Tests & CI right-panel tab (83.8) on Electron Desktop. */
export default function TestsCiPanel({ context }: { context: RightPanelContext }) {
  return <StudioTestsCiPanel context={context} inbox={desktopAgentsInbox} source={desktopAgentsSource} />;
}
