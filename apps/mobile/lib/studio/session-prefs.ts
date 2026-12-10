// swarm-stub: agents.sessions.{pin,archive} from WS-4
// Until WS-4 owns pin and archive on the computer, they live on this device.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod/v4";

import type { SessionPrefs } from "@/lib/studio/sessions";

export const SESSION_PREFS_CAP = 500;
const KeySchema = z.string().min(3).max(400);
const StoredSchema = z.object({
  pinned: z.array(KeySchema).max(SESSION_PREFS_CAP),
  archived: z.array(KeySchema).max(SESSION_PREFS_CAP),
});

function storageKey(ownerId: string): string {
  return `matrix.studio.session-prefs.${ownerId}`;
}

/** Keeps the newest `SESSION_PREFS_CAP` keys. */
function capped(list: readonly string[]): string[] {
  return list.slice(Math.max(0, list.length - SESSION_PREFS_CAP));
}

export interface StoredPrefs {
  pinned: string[];
  archived: string[];
}

export async function readSessionPrefs(ownerId: string): Promise<StoredPrefs> {
  try {
    const raw = await AsyncStorage.getItem(storageKey(ownerId));
    const parsed = StoredSchema.safeParse(raw ? JSON.parse(raw) : { pinned: [], archived: [] });
    return parsed.success ? parsed.data : { pinned: [], archived: [] };
  } catch (error: unknown) {
    console.warn("[studio] session prefs unreadable", error instanceof Error ? error.name : typeof error);
    return { pinned: [], archived: [] };
  }
}

export async function writeSessionPrefs(ownerId: string, prefs: StoredPrefs): Promise<void> {
  await AsyncStorage.setItem(storageKey(ownerId), JSON.stringify({ pinned: capped(prefs.pinned), archived: capped(prefs.archived) }));
}

export function toggled(list: readonly string[], key: string, on: boolean): string[] {
  const without = list.filter((entry) => entry !== key);
  return on ? capped([...without, key]) : without;
}

type PrefsChange = (current: StoredPrefs) => StoredPrefs;

function persist(ownerId: string, prefs: StoredPrefs): void {
  void writeSessionPrefs(ownerId, prefs).catch((error: unknown) => {
    console.warn("[studio] session prefs write failed", error instanceof Error ? error.name : typeof error);
  });
}

export function useSessionPrefs(ownerId: string | null | undefined) {
  const [stored, setStored] = useState<StoredPrefs>({ pinned: [], archived: [] });
  // Edits made before the stored prefs load are replayed on top of them, so the
  // load never undoes a pin or archive (and they are not written over the file early).
  const pending = useRef<PrefsChange[] | null>([]);
  useEffect(() => {
    if (!ownerId) return;
    let active = true;
    pending.current = [];
    void readSessionPrefs(ownerId).then((value) => {
      if (!active) return;
      const changes = pending.current ?? [];
      pending.current = null;
      const next = changes.reduce((current, change) => change(current), value);
      setStored(next);
      if (changes.length > 0) persist(ownerId, next);
    });
    return () => {
      active = false;
    };
  }, [ownerId]);
  const update = useCallback((change: PrefsChange) => {
    if (pending.current) {
      pending.current.push(change);
      setStored(change);
      return;
    }
    setStored((current) => {
      const next = change(current);
      if (ownerId) persist(ownerId, next);
      return next;
    });
  }, [ownerId]);
  const prefs: SessionPrefs = { pinned: new Set(stored.pinned), archived: new Set(stored.archived) };
  return { prefs, update };
}
