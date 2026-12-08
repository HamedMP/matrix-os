"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  mergeDesktopExtrasPatch,
  mergeOsViewStatePatch,
  type OsViewStateWithExtrasResponse,
} from "@matrix-os/contracts";
import type { DesktopExtrasClient, DesktopPatchBuilder } from "./desktop-extras-client";

export type DesktopExtrasStatus = "loading" | "unavailable" | "ready" | "error";

export interface DesktopExtrasHandle {
  status: DesktopExtrasStatus;
  state: OsViewStateWithExtrasResponse | null;
  /** Applies the patch at once and reconciles with the server; a failure reloads the server copy. */
  update: (build: DesktopPatchBuilder) => Promise<boolean>;
}

function applyLocally(state: OsViewStateWithExtrasResponse, build: DesktopPatchBuilder): OsViewStateWithExtrasResponse {
  const patch = build(state);
  if (!patch) return state;
  const { desktopExtras, ...documentPatch } = patch;
  return {
    ...state,
    document: Object.keys(documentPatch).length > 0 ? mergeOsViewStatePatch(state.document, documentPatch) : state.document,
    desktopExtras: desktopExtras ? mergeDesktopExtrasPatch(state.desktopExtras, desktopExtras) : state.desktopExtras,
  };
}

/**
 * Loads the owner's Desktop extras from the primary computer. `reloadKey` changes
 * whenever the gateway broadcasts `os-view:changed`, so every surface converges on
 * the revision the server committed.
 */
export function useDesktopExtras(client: DesktopExtrasClient | null, reloadKey: unknown): DesktopExtrasHandle {
  const [status, setStatus] = useState<DesktopExtrasStatus>(client ? "loading" : "unavailable");
  const [state, setState] = useState<OsViewStateWithExtrasResponse | null>(null);
  /** The newest state the server confirmed; optimistic edits are re-applied on top of it. */
  const confirmed = useRef<OsViewStateWithExtrasResponse | null>(null);
  const pending = useRef<Array<{ id: number; build: DesktopPatchBuilder }>>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextId = useRef(0);

  const show = useCallback(() => {
    const base = confirmed.current;
    setState(base ? pending.current.reduce((current, entry) => applyLocally(current, entry.build), base) : null);
  }, []);

  /** Older replies (a slower read or write) never replace a newer confirmed revision. */
  const confirm = useCallback((next: OsViewStateWithExtrasResponse) => {
    if (!confirmed.current || next.revision >= confirmed.current.revision) confirmed.current = next;
  }, []);

  useEffect(() => {
    if (!client) {
      setStatus("unavailable");
      return;
    }
    const controller = new AbortController();
    void client.load(controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      if (!loaded) {
        confirmed.current = null;
        setState(null);
        setStatus("unavailable");
        return;
      }
      confirm(loaded);
      show();
      setStatus("ready");
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[desktop] Desktop preferences failed to load:", error instanceof Error ? error.name : "UnknownError");
      setStatus((current) => current === "ready" ? current : "error");
    });
    return () => controller.abort();
  }, [client, confirm, reloadKey, show]);

  const update = useCallback((build: DesktopPatchBuilder): Promise<boolean> => {
    if (!client || !confirmed.current) return Promise.resolve(false);
    const id = nextId.current += 1;
    pending.current = [...pending.current, { id, build }];
    show();
    const done = () => { pending.current = pending.current.filter((entry) => entry.id !== id); };
    // One write at a time, each built from the newest confirmed revision.
    const run = queue.current.then(async () => {
      const base = confirmed.current;
      if (!base) { done(); show(); return false; }
      try {
        confirm(await client.update(base, build));
        done();
        show();
        return true;
      } catch (error: unknown) {
        console.warn("[desktop] Desktop change was not saved:", error instanceof Error ? error.name : "UnknownError");
        done();
        const latest = await client.load().catch((reloadError: unknown) => {
          console.warn("[desktop] Desktop preferences failed to reload:", reloadError instanceof Error ? reloadError.name : "UnknownError");
          return null;
        });
        if (latest) confirm(latest);
        // Either way the unsaved edit is gone from view: the last confirmed state shows again.
        show();
        return false;
      }
    });
    // Keep the queue moving even if a write throws past its own handling.
    queue.current = run.catch((error: unknown) => {
      console.warn("[desktop] Desktop change queue failed:", error instanceof Error ? error.name : "UnknownError");
      return false;
    });
    return run;
  }, [client, confirm, show]);

  return { status, state, update };
}
