import { useComputers } from "@/platform/use-computers";
import { localBridge, useWithThisMac } from "@/features/terminals/local";

/** The inventory, plus This Mac in the desktop app (its own herdr-core, offline when that runtime is missing) when the inventory lacks it. */
export function useStudioComputers(): ReturnType<typeof useComputers> {
  const inventory = useComputers();
  const computers = useWithThisMac(inventory.computers, localBridge() !== null);
  return { ...inventory, computers };
}
