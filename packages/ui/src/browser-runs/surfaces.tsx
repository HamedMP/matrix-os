import { Globe } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { ACTIVE_BROWSER_RUN_STATES, type BrowserRun } from "@matrix-os/contracts/browser-runs";
import type { SettingsPageProps } from "../settings/registry.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import type { RightPanelContext, TabSurfaceProps } from "../studio/registry/registries.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { AgentAccessSettings } from "./AgentAccessSettings.js";
import { BrowserSettingsTabs } from "./BrowserSettingsTabs.js";
import { AgentBrowserPanel } from "./AgentBrowserPanel.js";
import { BrowserRunsView, type BrowserRunsViewProps } from "./BrowserRunsView.js";
import { ChatBrowserRuns, type ChatBrowserRunsProps } from "./ChatBrowserRuns.js";
import { useBrowserRunsClient } from "./default-client.js";
import { normalizeBrowserComputerId } from "./format.js";
import { hasActiveRun } from "./run-copy.js";
import { useBrowserRunNavigation } from "./run-navigation.js";
import { BROWSER_RUNS_REFRESH_MS, useLiveRefresh, useRefreshHealth } from "./use-live-refresh.js";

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

export interface BrowserRunsSurfaceProps extends Partial<TabSurfaceProps> {
  /** Omit the outer SectionPage header when embedded inside Agents › Running (Figma 84.15). */
  embedded?: boolean;
  /** Optional computer filter (raw runtime slots like "primary" normalize to "computer:primary"). */
  computerId?: string | null;
  /** Restrict tiles and selected aside to active (non-terminal) runs. */
  activeOnly?: boolean;
  refreshMs?: BrowserRunsViewProps["refreshMs"];
}

/** The `__browser-runs__` surface on every host (and embedded inside Agents › Running). */
export function BrowserRunsSurface({ embedded, computerId, activeOnly, refreshMs }: BrowserRunsSurfaceProps = {}) {
  const { client, version } = useBrowserRunsClient();
  const navigation = useBrowserRunNavigation();
  const scopedComputerId = normalizeBrowserComputerId(computerId);
  if (!client) return <BrowserRunsUnavailable />;
  return (
    <BrowserRunsView key={`${version}:${scopedComputerId ?? "all"}`} client={client} computerId={scopedComputerId} embedded={embedded}
      activeOnly={activeOnly} onOpenRunWindow={navigation.openRunWindow} refreshMs={refreshMs} />
  );
}

export interface BrowserRunsCount {
  total: number;
  active: number;
  browsing: number;
  queued: number;
  needsYou: number;
  /** True when the server still had more pages past the safety cap; `ready` is false whenever truncated. */
  truncated: boolean;
  /** True only when the bound client loaded a complete, non-truncated count. */
  ready: boolean;
}

const EMPTY_BROWSER_RUNS_COUNT: BrowserRunsCount = { total: 0, active: 0, browsing: 0, queued: 0, needsYou: 0, truncated: false, ready: false };
const MAX_COUNT_PAGES = 10;

async function loadAllRunsForCount(
  client: BrowserRunsClient,
  computerId: string | undefined,
  signal: AbortSignal,
): Promise<{ runs: BrowserRun[]; truncated: boolean }> {
  const runs: BrowserRun[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_COUNT_PAGES; page += 1) {
    const response = await client.list(
      { ...(computerId ? { computerId } : {}), ...(cursor ? { cursor } : {}), limit: 100 },
      { signal },
    );
    runs.push(...response.runs);
    const next = response.nextCursor;
    if (!next) return { runs, truncated: false };
    if (seenCursors.has(next)) return { runs, truncated: true };
    seenCursors.add(next);
    cursor = next;
  }
  return { runs, truncated: true };
}

export interface BrowserRunsCountOptions {
  /** Optional computer filter (raw runtime slots like "primary" normalize to "computer:primary"). */
  computerId?: string | null;
  refreshMs?: number;
}

/**
 * Live browser run counts from the bound client for Agents › Running's "Browsers N" chip (Figma 84.15).
 * Follows `nextCursor` up to `MAX_COUNT_PAGES`; if more pages remain, returns `truncated: true, ready: false`
 * so a capped count is never presented as exact. Scoped to the same optional `computerId` as `BrowserRunsSurface`.
 */
export function useBrowserRunsCount(options?: number | BrowserRunsCountOptions): BrowserRunsCount {
  const refreshMs = typeof options === "number" ? options : (options?.refreshMs ?? BROWSER_RUNS_REFRESH_MS);
  const scopedComputerId = typeof options === "number" ? undefined : normalizeBrowserComputerId(options?.computerId);
  const { client, version } = useBrowserRunsClient();
  const resource = useSectionResource(
    async (signal) => (client ? loadAllRunsForCount(client, scopedComputerId, signal) : null),
    client ? `count:${version}:${scopedComputerId ?? "all"}` : "count:unbound",
  );
  const health = useRefreshHealth(client ? resource.status : "ready", refreshMs);
  const rawList = client ? (resource.data?.runs ?? []) : [];
  const list = scopedComputerId ? rawList.filter((run) => run.computerId === scopedComputerId) : rawList;
  useLiveRefresh(Boolean(client) && (hasActiveRun(list) || health.failing), resource.reload, health.intervalMs);
  if (!client || !resource.data) return EMPTY_BROWSER_RUNS_COUNT;
  const truncated = resource.data.truncated;
  return {
    total: list.length,
    active: list.filter((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state)).length,
    browsing: list.filter((run) => run.state === "browsing").length,
    queued: list.filter((run) => run.state === "queued").length,
    needsYou: list.filter((run) => run.state === "waiting_approval" || run.state === "handoff").length,
    truncated,
    ready: !truncated,
  };
}

/** Settings › Browser (Agent access) for every computer. */
export function BrowserSettingsPage(_props: SettingsPageProps) {
  const { client, version } = useBrowserRunsClient();
  if (!client) return <BrowserRunsUnavailable />;
  // Figma 84.16: the tab strip over WS-9's Profiles / Routing / Downloads and this Agent access content.
  return <BrowserSettingsTabs key={version} client={client} agentAccess={<AgentAccessSettings client={client} heading={false} />} />;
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
