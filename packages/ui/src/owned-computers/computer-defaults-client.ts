import type { OwnedComputerSummary } from "@matrix-os/contracts";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import type { DefaultComputerChoice } from "./ComputerDefaultsCard";

export { COMPUTER_DEFAULTS_PATH, createComputerDefaultsClient } from "@matrix-os/client";

/** "primary" is the Main computer; owned machines and paired nodes are listed by their durable UUIDs. */
export function defaultComputerChoices(owned: readonly OwnedComputerSummary[], nodes: readonly Pick<ComputeNode, "id" | "displayName">[]): DefaultComputerChoice[] {
  return [
    { id: "primary", label: "Main computer" },
    ...owned.map((computer) => ({ id: computer.machineId, label: computer.name })),
    ...nodes.map((node) => ({ id: node.id, label: node.displayName })),
  ];
}
