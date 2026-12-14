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
  const [selection, setSelection] = useState<StudioSelection>(ALL_COMPUTERS);
  // A pick made while the saved filter loads wins over it.
  const picked = useRef(false);
  useEffect(() => {
    if (!ownerId) return;
    picked.current = false;
    let active = true;
    void readStudioSelection(ownerId).then((value) => {
      if (active && !picked.current) setSelection(value);
    });
    return () => {
      active = false;
    };
  }, [ownerId]);
  const select = useCallback((next: StudioSelection) => {
    picked.current = true;
    setSelection(next);
    if (ownerId) void writeStudioSelection(ownerId, next);
  }, [ownerId]);
  return [selection, select] as const;
}
