import { Globe } from "lucide-react";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { SettingsPageProps } from "../settings/registry.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { BrowserSettingsTabs } from "./BrowserSettingsTabs.js";
import { AgentBrowserPanel } from "./AgentBrowserPanel.js";
import { BrowserRunsView } from "./BrowserRunsView.js";
import { ChatBrowserRuns, type ChatBrowserRunsProps } from "./ChatBrowserRuns.js";
import { useBrowserRunsClient } from "./default-client.js";
import { useBrowserRunNavigation } from "./run-navigation.js";

// Each surface is keyed by the client version and its scope (chat, computer): a host binding or unbinding
// the client, or a switch of chat or computer, remounts it, so it never shows the previous scope's runs or
// their live Approve buttons while the new list loads. Without a bound gateway client (connecting, signed
// out) surfaces say so; product code never falls back to the fixture.

/**
 * Shown while no host has bound the gateway client (connecting, or signed out). It updates by itself when a
 * client binds, so it asks for nothing.
 */
export function BrowserRunsUnavailable() {
  return <EmptyState icon={Globe} title="Browser use is unavailable" description="Not connected to a computer. This updates when Matrix connects." />;
}

/** Right panel › Agent browser, bound to the shared client. */
export function AgentBrowserTab({ context }: { context: RightPanelContext }) {
  const { client, version } = useBrowserRunsClient();
  const navigation = useBrowserRunNavigation();
  if (!client) return <BrowserRunsUnavailable />;
  return (
    <AgentBrowserPanel key={`${version}:${context.computerId}`} client={client} computerId={context.computerId} onOpenRunWindow={navigation.openRunWindow} />
  );
}

/** The `__browser-runs__` surface on every host. */
export function BrowserRunsSurface() {
  const { client, version } = useBrowserRunsClient();
  const navigation = useBrowserRunNavigation();
  if (!client) return <BrowserRunsUnavailable />;
  return <BrowserRunsView key={version} client={client} onOpenRunWindow={navigation.openRunWindow} />;
}

/** Settings › Browser (Agent access) for every computer. */
export function BrowserSettingsPage(_props: SettingsPageProps) {
  const { client, version } = useBrowserRunsClient();
  if (!client) return <BrowserRunsUnavailable />;
  // Figma 84.16: the tab strip over WS-9's Profiles / Routing / Downloads and this Agent access content.
  return <BrowserSettingsTabs key={version} client={client} agentAccess={<AgentAccessSettings client={client} />} />;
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
 * window use the host's bound routes; a route the host lacks hides its action. Renders nothing until a
 * gateway client is bound.
 */
export function ChatBrowserRunsSlot({ chatId, variant, onWatch, onOpenInBrowser, onOpenSettings }: ChatBrowserRunsSlotProps) {
  const { client, version } = useBrowserRunsClient();
  const navigation = useBrowserRunNavigation();
  if (!client) return null;
  return (
    <ChatBrowserRuns key={`${version}:${chatId}`} client={client} chatId={chatId} variant={variant} onOpenInBrowser={onOpenInBrowser}
      onWatch={onWatch ?? navigation.watch} onOpenSettings={onOpenSettings ?? navigation.openSettings} onOpenRunWindow={navigation.openRunWindow} />
  );
}
