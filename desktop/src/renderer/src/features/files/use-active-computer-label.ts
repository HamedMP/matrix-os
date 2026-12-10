import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";

/**
 * The connected computer's name, or undefined when unknown or `enabled` is off: "Main computer" for the primary slot
 * even before the computer list loads, otherwise the list's label for the selected slot.
 */
export function useConnectedComputerLabel(enabled = true): string | undefined {
  const connectionSlot = useConnection((state) => state.runtimeSlot);
  const serverSlot = useRuntimeComputers((state) => state.runtimeSlot);
  const slot = serverSlot ?? connectionSlot;
  const label = useRuntimeComputers((state) => state.computers.find((computer) => computer.runtimeSlot === slot)?.label);
  if (!enabled) return undefined;
  if (slot === "primary") return "Main computer";
  return label;
}

/** The connected computer's name for window chrome: "Main computer" for the primary slot. */
export function useActiveComputerLabel(): string {
  return useConnectedComputerLabel() ?? "Computer";
}
