import { ComputerDefaultsSchema, UpdateComputerDefaultsSchema } from "@matrix-os/contracts/lifecycle";
import type { OwnedComputerSummary } from "@matrix-os/contracts";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import type { ComputerDefaults, ComputerDefaultsWrite, DefaultComputerChoice } from "./ComputerDefaultsCard";

export const COMPUTER_DEFAULTS_PATH = "/api/studio/computer-defaults";

/**
 * WS-15 616f386946 on the owner's Main gateway. `send` is the host's Main transport (Web same-origin fetch, Electron
 * primary-session API). A non-OK reply throws with its status so the card can tell a 409 conflict from a failure.
 */
export function createComputerDefaultsClient(send: (path: string, init: RequestInit) => Promise<Response>) {
  const read = async (response: Response): Promise<ComputerDefaults> => {
    if (!response.ok) throw Object.assign(new Error("computer defaults request failed"), { status: response.status });
    return ComputerDefaultsSchema.parse(await response.json());
  };
  return {
    load: async (signal?: AbortSignal) => read(await send(COMPUTER_DEFAULTS_PATH, { method: "GET", signal })),
    save: async (body: ComputerDefaultsWrite) => read(await send(COMPUTER_DEFAULTS_PATH, {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(UpdateComputerDefaultsSchema.parse(body)),
    })),
  };
}

/** "primary" is the Main computer; owned machines and paired nodes are listed by their durable UUIDs. */
export function defaultComputerChoices(owned: readonly OwnedComputerSummary[], nodes: readonly Pick<ComputeNode, "id" | "displayName">[]): DefaultComputerChoice[] {
  return [
    { id: "primary", label: "Main computer" },
    ...owned.map((computer) => ({ id: computer.machineId, label: computer.name })),
    ...nodes.map((node) => ({ id: node.id, label: node.displayName })),
  ];
}
