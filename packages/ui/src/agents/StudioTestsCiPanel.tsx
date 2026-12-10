import { useState, useSyncExternalStore } from "react";
import { studioComputerKind, studioRefComputerId } from "@matrix-os/contracts/studio";
import type { InventoryAgentsSource } from "../studio/computers/agents-inventory-source.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import type { SharedAgentsInbox } from "./shared-inbox.js";
import { TestsCiTab } from "./TestsCiTab.js";

interface PanelProps {
  context: RightPanelContext;
  inbox: SharedAgentsInbox;
  source: InventoryAgentsSource;
}

/** Subscribe at the host panel boundary. Only a change to this slot's client resets its results. */
export function useStudioTestsCiPanel({ context, inbox, source }: PanelProps) {
  const { activeTab, computerId, projectPath } = context;
  // A shared tab is on no computer of the owner's, so it never matches one (no client, no results).
  const tabMatches = !activeTab || studioRefComputerId(activeTab) === computerId;
  const kind = studioComputerKind(computerId);
  const slot = tabMatches && kind === "matrix" ? computerId.slice("computer:".length) : null;
  const client = useSyncExternalStore(source.subscribe, () => slot === null ? null : inbox.store().clientFor(slot), () => null);
  // Keep the focused control across inventory updates. Reset results before displaying a replacement owner's client.
  const [binding, setBinding] = useState({ client, revision: 0 });
  if (binding.client !== client) setBinding({ client, revision: binding.revision + 1 });
  const unavailableReason = !tabMatches ? "mismatch" : kind === "matrix" ? "disconnected" : kind ?? "unsupported";
  return <TestsCiTab key={`${binding.revision}|${computerId}|${projectPath ?? ""}`}
    context={context} client={() => client} unavailableReason={unavailableReason} />;
}

export function StudioTestsCiPanel(props: PanelProps) {
  return useStudioTestsCiPanel(props);
}
