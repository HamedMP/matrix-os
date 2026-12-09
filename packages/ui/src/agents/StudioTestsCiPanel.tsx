import { useState } from "react";
import { studioComputerKind } from "@matrix-os/contracts/studio";
import { useAgentsSourceGeneration, type InventoryAgentsSource } from "../studio/computers/agents-inventory-source.js";
import type { RightPanelContext } from "../studio/registry/registries.js";
import type { SharedAgentsInbox } from "./shared-inbox.js";
import { TestsCiTab } from "./TestsCiTab.js";

/** Project paths are local to the panel's computer. Only its inventory client may read or run tests. */
export function StudioTestsCiPanel({ context, inbox, source }: {
  context: RightPanelContext;
  inbox: SharedAgentsInbox;
  source: InventoryAgentsSource;
}) {
  useAgentsSourceGeneration(source);
  const { activeTab, computerId, projectPath } = context;
  const tabMatches = !activeTab || activeTab.computerId === computerId;
  const kind = studioComputerKind(computerId);
  const client = tabMatches && kind === "matrix"
    ? inbox.store().clientFor(computerId.slice("computer:".length)) : null;
  // Keep the focused control across inventory updates. Reset results before displaying a replacement owner's client.
  const [binding, setBinding] = useState({ client, revision: 0 });
  if (binding.client !== client) setBinding({ client, revision: binding.revision + 1 });
  const unavailableReason = !tabMatches ? "mismatch" : kind === "matrix" ? "disconnected" : kind ?? "unsupported";
  return <TestsCiTab key={`${binding.revision}|${computerId}|${projectPath ?? ""}`}
    context={context} client={() => client} unavailableReason={unavailableReason} />;
}
