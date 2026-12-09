import { useMemo } from "react";
import { useComputers } from "@/platform/use-computers";
import { localBridge, withThisMac } from "@/features/terminals/local";

/** The inventory, plus This Mac in the desktop app (its own herdr-core) when the inventory lacks it. */
export function useStudioComputers(): ReturnType<typeof useComputers> {
  const inventory = useComputers();
  const desktop = localBridge() !== null;
  const computers = useMemo(() => withThisMac(inventory.computers, desktop), [inventory.computers, desktop]);
  return { ...inventory, computers };
}
