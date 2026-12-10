"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createViewStateSync, isMatrixClientError, MatrixClientError, VIEW_STATE_DEBOUNCE_MS, type ViewStateApi, type ViewStateSync } from "@matrix-os/client";
import { XP_CLASSIC_VIEW_ID, type ViewId } from "@matrix-os/contracts/view-registry";
import { emptyLayout, parseLayout, type XpLayout } from "./model";

/** The view's own `views.state` slot, as the hook needs it (the host passes the SDK calls). */
export interface XpLayoutStore {
  /** The slot this store reads and writes (defaults to XP Classic's). */
  view?: ViewId;
  get(): Promise<{ revision: number; document: unknown }>;
  /** Resolves with the new revision; rejects with `{ code: "conflict" }` when `baseRevision` is stale. */
  patch(baseRevision: number, document: Record<string, unknown>): Promise<number>;
}

export const XP_SAVE_DELAY_MS = VIEW_STATE_DEBOUNCE_MS;
const LAYOUT_KEYS: readonly (keyof XpLayout)[] = ["version", "windows", "opened", "focused"];

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** The store as the SDK's view-state API: a host store's `{ code: "conflict" }` becomes the SDK's conflict error. */
function storeApi(store: XpLayoutStore): ViewStateApi {
  return {
    get: async () => {
      const slot = await store.get();
      return { revision: slot.revision, document: asRecord(slot.document) };
    },
    patch: async ({ baseRevision, document }) => {
      try {
        return { revision: await store.patch(baseRevision, document) };
      } catch (error: unknown) {
        if (!isMatrixClientError(error) && asRecord(error).code === "conflict") throw new MatrixClientError("conflict");
        throw error;
      }
    },
  };
}

/**
 * A windowed skin's layout (XP Classic, Win11), loaded from and saved to its
 * views.state slot through the same sync as every other view (spec 2773 V4):
 * debounced saves, another device's changes merged in, and when both devices
 * changed the windows the local layout stays on screen but unsaved until the
 * user picks "Keep mine" or "Use theirs" (`conflict` is true meanwhile).
 */
export function useXpLayout(store: XpLayoutStore) {
  const [layout, setLayout] = useState<XpLayout>(emptyLayout);
  const [loaded, setLoaded] = useState(false);
  const [conflict, setConflict] = useState(false);
  const sync = useRef<ViewStateSync | null>(null);
  const latest = useRef<XpLayout>(layout);
  const touched = useRef(false);

  useEffect(() => {
    let active = true;
    let created: ViewStateSync | null = null;
    store.get().then(
      (slot) => {
        if (!active) return;
        created = createViewStateSync({
          api: storeApi(store),
          view: store.view ?? XP_CLASSIC_VIEW_ID,
          initial: { revision: slot.revision, document: asRecord(slot.document) },
          // One coherent layout: windows, taskbar order and focus never mix two devices' versions.
          linkedKeys: LAYOUT_KEYS,
          onConflict: () => { if (active) setConflict(true); },
          onError: (code) => console.warn("[windowed-view] layout save failed", code),
        });
        sync.current = created;
        // A change made while loading wins over the stored layout.
        if (touched.current) created.set({ ...created.current(), ...latest.current });
        else { const parsed = parseLayout(slot.document); latest.current = parsed; setLayout(parsed); }
        setLoaded(true);
      },
      (error: unknown) => {
        console.warn("[windowed-view] layout load failed", error instanceof Error ? error.name : "UnknownError");
        if (active) setLoaded(true);
      },
    );
    return () => {
      active = false;
      sync.current = null;
      // The last change is saved, not dropped, when the view closes.
      if (created) { const closing = created; void closing.flush().finally(() => closing.dispose()); }
    };
  }, [store]);

  const update = useCallback((change: (current: XpLayout) => XpLayout) => {
    touched.current = true;
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setLayout(next);
    // Unknown top-level keys another version wrote are kept.
    sync.current?.set({ ...sync.current.current(), ...next });
  }, []);

  const resolve = useCallback(async (choice: "mine" | "theirs") => {
    const current = sync.current;
    if (!current) return;
    try {
      if (choice === "mine") await current.keepMine();
      else {
        await current.useTheirs();
        const parsed = parseLayout(current.current());
        latest.current = parsed;
        setLayout(parsed);
      }
      setConflict(current.conflicts().length > 0);
    } catch (error: unknown) {
      console.warn("[windowed-view] layout conflict not resolved", isMatrixClientError(error) ? error.code : "unavailable");
    }
  }, []);

  const keepMine = useCallback(() => resolve("mine"), [resolve]);
  const takeTheirs = useCallback(() => resolve("theirs"), [resolve]);

  return { layout, loaded, update, conflict, keepMine, takeTheirs };
}
