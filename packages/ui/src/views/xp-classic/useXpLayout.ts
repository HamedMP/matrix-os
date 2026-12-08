"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { emptyLayout, parseLayout, type XpLayout } from "./model";

/** The view's own `views.state` slot, as the hook needs it (the host passes the SDK calls). */
export interface XpLayoutStore {
  get(): Promise<{ revision: number; document: unknown }>;
  /** Resolves with the new revision; rejects with `{ code: "conflict" }` when `baseRevision` is stale. */
  patch(baseRevision: number, document: XpLayout): Promise<number>;
}

export const XP_SAVE_DELAY_MS = 400;

const isConflict = (error: unknown) => typeof error === "object" && error !== null && (error as { code?: unknown }).code === "conflict";

/**
 * XP Classic's layout, loaded from and saved to its views.state slot. Saves are
 * debounced; a conflict (another device saved) keeps the local layout and
 * saves it on the latest revision, so a local move is never silently dropped.
 */
export function useXpLayout(store: XpLayoutStore) {
  const [layout, setLayout] = useState<XpLayout>(emptyLayout);
  const [loaded, setLoaded] = useState(false);
  const revision = useRef(0);
  const touched = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<XpLayout>(layout);

  useEffect(() => {
    let active = true;
    store.get().then(
      (slot) => {
        if (!active) return;
        revision.current = slot.revision;
        // A change made while loading wins over the stored layout.
        if (!touched.current) { const parsed = parseLayout(slot.document); latest.current = parsed; setLayout(parsed); }
        setLoaded(true);
      },
      (error: unknown) => {
        console.warn("[xp-classic] layout load failed", error instanceof Error ? error.name : "UnknownError");
        if (active) setLoaded(true);
      },
    );
    return () => {
      active = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [store]);

  const saving = useRef<Promise<void> | null>(null);
  const pending = useRef(false);

  const saveOnce = useCallback(async () => {
    const document = latest.current;
    try {
      revision.current = await store.patch(revision.current, document);
    } catch (error: unknown) {
      if (!isConflict(error)) {
        console.warn("[xp-classic] layout save failed", error instanceof Error ? error.name : "UnknownError");
        return;
      }
      // The layout is one coherent document: this device's layout wins, on the latest revision.
      try {
        revision.current = (await store.get()).revision;
        revision.current = await store.patch(revision.current, latest.current);
      } catch (retryError: unknown) {
        console.warn("[xp-classic] layout save retry failed", retryError instanceof Error ? retryError.name : "UnknownError");
      }
    }
  }, [store]);

  /** One save at a time; a change made during a save is saved right after it (never dropped, never racing). */
  const save = useCallback(async () => {
    timer.current = null;
    if (saving.current) { pending.current = true; return; }
    saving.current = (async () => {
      do {
        pending.current = false;
        await saveOnce();
      } while (pending.current);
    })().finally(() => { saving.current = null; });
    await saving.current;
  }, [saveOnce]);

  const update = useCallback((change: (current: XpLayout) => XpLayout) => {
    touched.current = true;
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setLayout(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void save(); }, XP_SAVE_DELAY_MS);
  }, [save]);

  return { layout, loaded, update };
}
