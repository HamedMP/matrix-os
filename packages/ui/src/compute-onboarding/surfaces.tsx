import type { SettingsPageProps } from "../settings/registry.js";
import { AddComputerView } from "./AddComputerView.js";
import { computeNodesClient } from "./default-client.js";

/** The `__add-computer__` surface on every host. */
export function AddComputerSurface() {
  return <AddComputerView client={computeNodesClient()} />;
}

/** Settings › Add a computer. */
export function AddComputerSettingsPage(_props: SettingsPageProps) {
  return <AddComputerView client={computeNodesClient()} />;
}
