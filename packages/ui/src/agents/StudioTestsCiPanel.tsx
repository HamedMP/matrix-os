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
  const generation = useAgentsSourceGeneration(source);
  const { activeTab, computerId, projectPath } = context;
  const tabMatches = !activeTab || activeTab.computerId === computerId;
  const client = tabMatches && studioComputerKind(computerId) === "matrix"
    ? inbox.store().clientFor(computerId.slice("computer:".length)) : null;
  return <TestsCiTab key={`${generation}|${computerId}|${projectPath ?? ""}|${tabMatches}`}
    context={context} client={() => client} />;
}
