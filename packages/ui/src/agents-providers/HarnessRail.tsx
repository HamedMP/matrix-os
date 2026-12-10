import { useLocalObservationExpiry } from "../local-observation-expiry.js";
import { capabilityRowStatus, resolvedWorkflowRowStatus } from "./workflow-row-status.js";
import { AgentRow } from "./AgentRow.js";
import { StudioRoutesTable, type HarnessRow } from "./StudioRoutesTable.js";
import { HarnessCatalogTable } from "./HarnessCatalogTable.js";
import { harnessCatalogFacts, harnessCatalogRows, type HarnessCatalogFacts } from "./harness-catalog-rows.js";
import { studioCatalogStatus, studioRoutePresentation } from "./studio-route-presentation.js";
import { gatewayCreditStaleAfter } from "./utils.js";
import { resolveHarnessConnection } from "./harness-connection.js";
import {nativeClaudeConnection, nativeClaudeAuthenticationExpiry} from "./legacy-claude-connection.js";
import type {NativeObservationTime} from "./use-native-observation-clock.js";
import type { ReactNode } from "react";
import type {
  ProviderAccessSource,
  ProviderAccount,
  ProviderHarnessInstance,
  ProviderHarnessKind,
  ProviderWorkflowCapability,
  ProviderSettingsSnapshot,
} from "@matrix-os/contracts";

export { HarnessIcon } from "./AgentRow.js";

export function HarnessRail({
  harnesses,
  sources,
  accounts = [],
  nativeObservationTime,
  selectedId,
  onSelect,
  renderDetails,
  statusOverride,
  inventory = [],
  renderInventory,
  catalog = [],
  renderCatalog,
  studioSnapshot,
  studioActions,
  catalogView = false,
  onCatalogRefresh,
  catalogRefreshing,
  onCatalogSetPath,
}: {
  /** 93.7 Set path for a harness not on PATH (only where the computer allows it). */
  onCatalogSetPath?: (id: string, path: string) => void;
  /** 93.7 header Refresh (re-reads the snapshot). */
  onCatalogRefresh?: () => void;
  catalogRefreshing?: boolean;
  studioSnapshot?: ProviderSettingsSnapshot;
  studioActions?: ReactNode;
  /** Figma 93.7 'All harnesses': the same rows as the 93.6 table, with Found and Models columns. */
  catalogView?: boolean;
  harnesses: ProviderHarnessInstance[];
  inventory?: ProviderWorkflowCapability[];
  catalog?: ProviderSettingsSnapshot["harnessCatalog"];
  renderCatalog?: (entry: ProviderSettingsSnapshot["harnessCatalog"][number]) => ReactNode;
  renderInventory?: (item: ProviderWorkflowCapability) => ReactNode;
  sources: ProviderAccessSource[];
  accounts?: ProviderAccount[];
  nativeObservationTime?: NativeObservationTime;
  selectedId: string | null;
  disabled: boolean;
  statusOverride?: Record<string, string>;
  canRefreshEnable?: boolean;
  canEnable: (harness: ProviderHarnessInstance) => boolean;
  onSelect: (id: string) => void;
  onEnable: (harness: ProviderHarnessInstance) => void;
  renderDetails: (harness: ProviderHarnessInstance) => ReactNode;
}) {
  const now = useLocalObservationExpiry([
    ...sources.map(item => item.localObservation?.staleAfter), ...harnesses.map(item => item.localObservation?.staleAfter),
    ...accounts.map(nativeClaudeAuthenticationExpiry),
    ...(studioSnapshot ? sources.flatMap(source => [source.readiness.staleAfter, gatewayCreditStaleAfter(source)]) : []),
  ]);
  const facts = new Map<string, HarnessCatalogFacts>();
  const rows: HarnessRow[] = harnesses.map(harness => {
    facts.set(harness.id, harnessCatalogFacts(harness, studioSnapshot));
    const source = resolveHarnessConnection(harness, accounts, sources).source;
    const native = nativeClaudeConnection(harness, accounts, sources, nativeObservationTime?.now, nativeObservationTime?.observedAt);
    const connection = resolvedWorkflowRowStatus(harness, source, statusOverride?.[harness.id]);
    const setup = studioSnapshot?.harnessCatalog?.find(entry => entry.harness === harness.harness && entry.available && entry.setupAction === "open_terminal");
    const route = studioSnapshot && studioRoutePresentation(harness, sources, studioSnapshot,
      statusOverride?.[harness.id] === "Connecting" ? "Connecting" : connection, now ?? Date.now());
    return {
      id: harness.id, harness: harness.harness,
      name: harness.harness === "claude" && harness.displayName === "Claude" ? "Claude Code" : harness.displayName,
      status: native ? "Connected" : connection,
      ...route,
      ...(setup ? {status: studioCatalogStatus(setup, connection), disabledRoute: harness.configuredEnabled === false,
        unavailable: route?.unavailable || route?.status === "Route unavailable"} : {}),
      accent: harness.accentColor ?? "none",
      expanded: harness.id === selectedId,
      onToggle: () => onSelect(harness.id),
      children: renderDetails(harness),
    };
  });
  const observed = [
    ...inventory.map(item => ({ item, id: item.harnessInstanceId, details: renderInventory?.(item) })),
    ...catalog.map(item => ({ item, id: `catalog:${item.harness}`, details: renderCatalog?.(item) })),
  ];
  for (const { item, id, details } of observed) {
    const entry = studioSnapshot?.harnessCatalog?.find(candidate => candidate.harness === item.harness);
    facts.set(id, { installState: item.installState, modelCount: null });
    rows.push({
      id, harness: item.harness, name: item.displayName,
      status: entry ? studioCatalogStatus(entry, statusOverride?.[id]) : capabilityRowStatus(item.installState, statusOverride?.[id]),
      expanded: id === selectedId, onToggle: () => onSelect(id),
      children: entry?.available && entry.setupAction === "open_terminal" && !("runnable" in item)
        ? <>{renderCatalog?.(entry)}{details}</> : details,
    });
  }
  const groups: { name: string; kinds: ProviderHarnessKind[] }[] = [
    { name: "Coding agents", kinds: ["claude", "codex", "opencode", "pi"] },
    { name: "General agents", kinds: ["hermes", "openclaw"] },
  ];
  const order = groups.flatMap(group => group.kinds);
  const position = (kind: ProviderHarnessKind) => order.includes(kind) ? order.indexOf(kind) : order.length;
  rows.sort((a, b) => position(a.harness) - position(b.harness));
  // Lead qa14 + dc44611355: a row the loaded snapshot still has as checking settles, from local discovery when All
  // harnesses asked for it, else as 'Not installed' (never a spinner waiting on a page the owner didn't open).
  const discovered = studioSnapshot?.harnessDiscovery?.state === "ready" ? studioSnapshot.harnessDiscovery.harnesses : [];
  for (const row of studioSnapshot ? rows : []) {
    if (row.status !== "Checking installation") continue;
    const binary = discovered.find((entry) => entry.id === row.harness)?.binary;
    if (binary?.state === "blocked") row.status = "Not used";
    else if (binary?.state === "found") row.status = "Installed";
    else row.status = "Not installed";
  }
  if (studioSnapshot && catalogView) {
    return <HarnessCatalogTable rows={harnessCatalogRows(rows, facts, studioSnapshot.harnessDiscovery, { checking: catalogRefreshing })}
      onSetPath={onCatalogSetPath} onRefresh={onCatalogRefresh} refreshing={catalogRefreshing} />;
  }
  if (studioSnapshot) return <StudioRoutesTable rows={rows} actions={studioActions} />;
  return (
    <section className="matrix-ap-agent-groups" aria-label="Installed agents">
      {groups.map(({name, kinds}) => {
        const items = rows.filter(row => kinds.includes(row.harness));
        if (!items.length) return null;
        return <section key={name} className={name === "Coding agents" ? "matrix-ap-agent-list matrix-ap-coding-agents" : "matrix-ap-agent-list"} aria-label={name}>
          <div className="matrix-ap-list-heading"><h2>{name}</h2></div>
          {items.map(row => <AgentRow key={row.id} {...row} />)}
        </section>;
      })}
    </section>
  );
}
