import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { SettingsPageProps } from "../settings/registry.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { AgentBrowserPanel } from "./AgentBrowserPanel.js";
import { BrowserRunsView } from "./BrowserRunsView.js";
import { ChatBrowserRuns } from "./ChatBrowserRuns.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { BROWSER_RUNS_TITLE, browserRunsTabRef, useBrowserRunsClient } from "./default-client.js";
import { focusBrowserRun } from "./run-focus.js";

// Each surface is keyed by the client version: when a host binds the gateway client after the first
// render (or unbinds on sign-out), the surface remounts and reloads from the new client.

/** Right panel › Agent browser, bound to the shared client. */
export function AgentBrowserTab({ context }: { context: RightPanelContext }) {
  const { client, version } = useBrowserRunsClient();
  return <AgentBrowserPanel key={version} client={client} computerId={context.computerId} />;
}

/** The `__browser-runs__` surface on every host. */
export function BrowserRunsSurface() {
  const { client, version } = useBrowserRunsClient();
  return <BrowserRunsView key={version} client={client} />;
}

/** Settings › Browser (Agent access) for every computer. */
export function BrowserSettingsPage(_props: SettingsPageProps) {
  const { client, version } = useBrowserRunsClient();
  return <AgentAccessSettings key={version} client={client} />;
}

export interface ChatBrowserRunsSlotProps {
  chatId: string;
  onWatch?: (run: BrowserRun) => void;
  onOpenInBrowser?: (url: string) => void;
  onOpenSettings?: () => void;
}

/**
 * The one line a Chat thread adds after its turns (WS-5 owns the thread; this is an additive mount).
 * Hosts render it only while `browser_agent_runs` is on.
 */
export function ChatBrowserRunsSlot({ chatId, onWatch, onOpenInBrowser, onOpenSettings }: ChatBrowserRunsSlotProps) {
  const host = studioHost.host;
  const { client, version } = useBrowserRunsClient();
  return (
    <ChatBrowserRuns key={version} client={client} chatId={chatId} onOpenInBrowser={onOpenInBrowser}
      onWatch={onWatch ?? ((run) => {
        focusBrowserRun(run.runId);
        host.openTab(browserRunsTabRef(run.computerId), { title: BROWSER_RUNS_TITLE });
      })}
      onOpenSettings={onOpenSettings ?? (() => host.openSettings("browser"))} />
  );
}
