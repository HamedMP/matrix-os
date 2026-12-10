import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { deriveChatPickerEntries } from "../../chat-picker-entries.js";

/** One of the owner's computers, as the host's inventory knows it. */
export interface ChatRunOnChoice {
  /** `computer:<runtimeSlot>`, the id the ComputerBinding and Studio use. */
  id: string;
  name: string;
  /** Harness labels it can run; the host knows them only for the computer it is connected to. */
  harnesses?: string[];
  /** Why it can't be chosen ("Offline", "Unavailable"). */
  unavailableReason?: string;
}

export const RUN_ON_STARTED_CHAT = "Start a new chat to switch";

/** The harnesses a catalog can run now, named as the model picker names them. */
export function chatRunOnHarnessLabels(catalog: CanonicalProviderCatalog | null | undefined): string[] {
  if (!catalog) return [];
  return deriveChatPickerEntries(catalog)
    .filter((entry) => entry.instances.some((instance) => instance.availability === "available"))
    .map((entry) => entry.label);
}
