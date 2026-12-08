import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";

/** The connected computer's name for window chrome: "Main computer" for the primary slot. */
export function useActiveComputerLabel(): string {
  const connectionSlot = useConnection((state) => state.runtimeSlot);
  const serverSlot = useRuntimeComputers((state) => state.runtimeSlot);
  const slot = serverSlot ?? connectionSlot;
  const label = useRuntimeComputers((state) => state.computers.find((computer) => computer.runtimeSlot === slot)?.label);
  if (slot === "primary") return "Main computer";
  return label ?? "Computer";
}
