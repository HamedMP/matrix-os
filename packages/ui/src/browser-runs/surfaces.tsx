import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { SettingsPageProps } from "../settings/registry.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { AgentBrowserPanel } from "./AgentBrowserPanel.js";
import { BrowserRunsView } from "./BrowserRunsView.js";
import { ChatBrowserRuns, type ChatBrowserRunsProps } from "./ChatBrowserRuns.js";
import { browserRunsClient } from "./default-client.js";
import { useBrowserRunNavigation } from "./run-navigation.js";

// Each surface is keyed by its scope (chat, computer), so a switch never shows the previous scope's runs or
// their live Approve buttons while the new list loads.

/** Right panel › Agent browser, bound to the shared client. */
export function AgentBrowserTab({ context }: { context: RightPanelContext }) {
  const navigation = useBrowserRunNavigation();
  return <AgentBrowserPanel key={context.computerId} client={browserRunsClient()} computerId={context.computerId} onOpenRunWindow={navigation.openRunWindow} />;
}

/** The `__browser-runs__` surface on every host. */
export function BrowserRunsSurface() {
  const navigation = useBrowserRunNavigation();
  return <BrowserRunsView client={browserRunsClient()} onOpenRunWindow={navigation.openRunWindow} />;
}

/** Settings › Browser (Agent access) for every computer. */
export function BrowserSettingsPage(_props: SettingsPageProps) {
  return <AgentAccessSettings client={browserRunsClient()} />;
}

export interface ChatBrowserRunsSlotProps {
  chatId: string;
  variant?: ChatBrowserRunsProps["variant"];
  onWatch?: (run: BrowserRun) => void;
  onOpenInBrowser?: (url: string) => void;
  onOpenSettings?: () => void;
}

/**
 * The one line a Chat thread adds after its turns (WS-5 owns the thread; this is an additive mount).
 * Hosts render it only while browser use is on (`browserRunsEnabled`). Watch, Settings and the run's
 * window use the host's bound routes; a route the host lacks hides its action.
 */
export function ChatBrowserRunsSlot({ chatId, variant, onWatch, onOpenInBrowser, onOpenSettings }: ChatBrowserRunsSlotProps) {
  const navigation = useBrowserRunNavigation();
  return (
    <ChatBrowserRuns key={chatId} client={browserRunsClient()} chatId={chatId} variant={variant} onOpenInBrowser={onOpenInBrowser}
      onWatch={onWatch ?? navigation.watch} onOpenSettings={onOpenSettings ?? navigation.openSettings} onOpenRunWindow={navigation.openRunWindow} />
  );
}
