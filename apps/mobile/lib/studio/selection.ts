import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";

/** "all" or a computer id (`handle:slot`). */
export type StudioSelection = string;
export const ALL_COMPUTERS = "all";

const SELECTION_PATTERN = /^(all|[a-z0-9][a-z0-9-]{0,62}:[A-Za-z0-9_-]{1,64})$/;

function storageKey(ownerId: string): string {
  return `matrix.studio.selection.${ownerId}`;
}

export async function readStudioSelection(ownerId: string): Promise<StudioSelection> {
  try {
    const stored = await AsyncStorage.getItem(storageKey(ownerId));
    return stored && SELECTION_PATTERN.test(stored) ? stored : ALL_COMPUTERS;
  } catch (error: unknown) {
    console.warn("[studio] selection read failed", error instanceof Error ? error.name : typeof error);
    return ALL_COMPUTERS;
  }
}

export async function writeStudioSelection(ownerId: string, selection: StudioSelection): Promise<void> {
  if (!SELECTION_PATTERN.test(selection)) return;
  try {
    await AsyncStorage.setItem(storageKey(ownerId), selection);
  } catch (error: unknown) {
    console.warn("[studio] selection write failed", error instanceof Error ? error.name : typeof error);
  }
}

/** The computer filter on Studio, remembered per user (MB-S1). */
export function useStudioSelection(ownerId: string | null | undefined) {
  const [stored, setStored] = useState<{ ownerId: typeof ownerId; selection: StudioSelection }>({ ownerId, selection: ALL_COMPUTERS });
  const selectionVersion = useRef(0);
  useEffect(() => {
    if (!ownerId) return;
    let active = true;
    const version = selectionVersion.current;
    void readStudioSelection(ownerId).then((value) => {
      if (active && version === selectionVersion.current) setStored({ ownerId, selection: value });
    });
    return () => {
      active = false;
    };
  }, [ownerId]);
  const select = useCallback((next: StudioSelection) => {
    if (!SELECTION_PATTERN.test(next)) return;
    selectionVersion.current += 1;
    setStored({ ownerId, selection: next });
    if (ownerId) void writeStudioSelection(ownerId, next);
  }, [ownerId]);
  return [stored.ownerId === ownerId ? stored.selection : ALL_COMPUTERS, select] as const;
}
