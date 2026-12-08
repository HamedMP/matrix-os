import { useLocalObservationExpiry } from "../local-observation-expiry.js";
import { capabilityRowStatus, resolvedWorkflowRowStatus } from "./workflow-row-status.js";
import { AgentRow } from "./AgentRow.js";
import { StudioRoutesTable, type HarnessRow } from "./StudioRoutesTable.js";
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
  studioModelProviders,
  studioActions,
}: {
  studioModelProviders?: ProviderSettingsSnapshot["modelProviders"];
  studioActions?: ReactNode;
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
  useLocalObservationExpiry([...sources.map(item => item.localObservation?.staleAfter), ...harnesses.map(item => item.localObservation?.staleAfter), ...accounts.map(nativeClaudeAuthenticationExpiry)]);
  const rows: HarnessRow[] = harnesses.map(harness => {
    const source = resolveHarnessConnection(harness, accounts, sources).source;
    const native = nativeClaudeConnection(harness, accounts, sources, nativeObservationTime?.now, nativeObservationTime?.observedAt);
    const provider = studioModelProviders?.find(item => item.id === harness.route.providerId);
    return {
      id: harness.id, harness: harness.harness,
      name: harness.harness === "claude" && harness.displayName === "Claude" ? "Claude Code" : harness.displayName,
      status: studioModelProviders && harness.routeAvailability === "catalog_unavailable" ? "Route unavailable"
        : native && (!studioModelProviders || native.source.id === source?.id) ? "Connected"
        : resolvedWorkflowRowStatus(harness, source, statusOverride?.[harness.id]),
      paidThrough: source?.displayName,
      model: provider?.models.find(item => item.id === harness.route.modelId)?.displayName ?? harness.route.modelId,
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
    rows.push({
      id, harness: item.harness, name: item.displayName,
      status: capabilityRowStatus(item.installState, statusOverride?.[id]),
      expanded: id === selectedId, onToggle: () => onSelect(id), children: details,
    });
  }
  const groups: { name: string; kinds: ProviderHarnessKind[] }[] = [
    { name: "Coding agents", kinds: ["claude", "codex", "opencode", "pi"] },
    { name: "General agents", kinds: ["hermes", "openclaw"] },
  ];
  const order = groups.flatMap(group => group.kinds);
  const position = (kind: ProviderHarnessKind) => order.includes(kind) ? order.indexOf(kind) : order.length;
  rows.sort((a, b) => position(a.harness) - position(b.harness));
  if (studioModelProviders) return <StudioRoutesTable rows={rows} actions={studioActions} />;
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
