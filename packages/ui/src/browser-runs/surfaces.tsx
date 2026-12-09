import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { SettingsPageProps } from "../settings/registry.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { AgentBrowserPanel } from "./AgentBrowserPanel.js";
import { BrowserRunsView } from "./BrowserRunsView.js";
import { ChatBrowserRuns } from "./ChatBrowserRuns.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { BROWSER_RUNS_TITLE, browserRunsClient, browserRunsTabRef } from "./default-client.js";
import { focusBrowserRun } from "./run-focus.js";

/** Right panel › Agent browser, bound to the shared client. */
export function AgentBrowserTab({ context }: { context: RightPanelContext }) {
  return <AgentBrowserPanel client={browserRunsClient()} computerId={context.computerId} />;
}

/** The `__browser-runs__` surface on every host. */
export function BrowserRunsSurface() {
  return <BrowserRunsView client={browserRunsClient()} />;
}

/** Settings › Browser (Agent access) for every computer. */
export function BrowserSettingsPage(_props: SettingsPageProps) {
  return <AgentAccessSettings client={browserRunsClient()} />;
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
  return (
    <ChatBrowserRuns client={browserRunsClient()} chatId={chatId} onOpenInBrowser={onOpenInBrowser}
      onWatch={onWatch ?? ((run) => {
        focusBrowserRun(run.runId);
        host.openTab(browserRunsTabRef(run.computerId), { title: BROWSER_RUNS_TITLE });
      })}
      onOpenSettings={onOpenSettings ?? (() => host.openSettings("browser"))} />
  );
}
