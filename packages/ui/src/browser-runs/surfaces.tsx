import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import type { SettingsPageProps } from "../settings/registry.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { AgentBrowserPanel } from "./AgentBrowserPanel.js";
import { BrowserRunsView } from "./BrowserRunsView.js";
import { browserRunsClient } from "./default-client.js";

/** Right panel › Agent browser, bound to the shared client. */
export function AgentBrowserTab({ context }: { context: RightPanelContext }) {
  return <AgentBrowserPanel client={browserRunsClient()} computerId={context.computerId} />;
}

/** The `__browser-runs__` surface on every host. */
export function BrowserRunsSurface() {
  return <BrowserRunsView client={browserRunsClient()} />;
}

/** Settings › Browser (Agent access) for this computer. */
export function BrowserSettingsPage(_props: SettingsPageProps) {
  return <AgentAccessSettings client={browserRunsClient()} computerId={STUDIO_LOCAL_COMPUTER_ID} computerName="This computer" />;
}
