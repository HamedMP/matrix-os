import type { StudioComputer } from "@/lib/studio/model";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

/** The owner's primary computer (Brain, Store installs); the first online one stands in otherwise. */
export function pickHomeComputer(computers: readonly StudioComputer[]): StudioComputer | null {
  const online = computers.filter((computer) => computer.availability === "available");
  return online.find((computer) => computer.slot === "primary") ?? online[0] ?? null;
}

export function useHomeComputer(): StudioComputer | null {
  const { computers } = useStudioComputers();
  return pickHomeComputer(computers);
}
