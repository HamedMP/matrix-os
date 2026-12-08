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
  /**
   * The client (one computer, one sign-in) the confirmed state and queued edits belong to.
   * A switch starts fresh: nothing confirmed by, or built for, the old computer reaches the new one.
   */
  const owner = useRef<DesktopExtrasClient | null>(client);
  const [shownFor, setShownFor] = useState(client);
  if (shownFor !== client) {
    // Render-time reset, so the new computer never shows the old one's Desktop even for a frame.
    setShownFor(client);
    setState(null);
    setStatus(client ? "loading" : "unavailable");
  }

  const show = useCallback(() => {
    const base = confirmed.current;
    setState(base ? pending.current.reduce((current, entry) => applyLocally(current, entry.build), base) : null);
  }, []);

  /** Older replies (a slower read or write) never replace a newer confirmed revision; another client's never count. */
  const confirm = useCallback((next: OsViewStateWithExtrasResponse, from: DesktopExtrasClient) => {
    if (from !== owner.current) return false;
    if (!confirmed.current || next.revision >= confirmed.current.revision) confirmed.current = next;
    return true;
  }, []);

  useEffect(() => {
    if (owner.current === client) return;
    owner.current = client;
    confirmed.current = null;
    pending.current = [];
    queue.current = Promise.resolve();
  }, [client]);

  useEffect(() => {
    if (!client) {
      setStatus("unavailable");
      return;
    }
    const controller = new AbortController();
    void client.load(controller.signal).then((loaded) => {
      if (controller.signal.aborted || owner.current !== client) return;
      if (!loaded) {
        confirmed.current = null;
        setState(null);
        setStatus("unavailable");
        return;
      }
      confirm(loaded, client);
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
    // Only for the computer whose state is confirmed: right after a switch nothing is, until it loads.
    if (!client || owner.current !== client || !confirmed.current) return Promise.resolve(false);
    const id = nextId.current += 1;
    pending.current = [...pending.current, { id, build }];
    show();
    const done = () => { pending.current = pending.current.filter((entry) => entry.id !== id); };
    // One write at a time, each built from the newest confirmed revision.
    const run = queue.current.then(async () => {
      if (owner.current !== client) return false;
      const base = confirmed.current;
      if (!base) { done(); show(); return false; }
      try {
        const saved = await client.update(base, build);
        if (!confirm(saved, client)) return false;
        done();
        show();
        return true;
      } catch (error: unknown) {
        console.warn("[desktop] Desktop change was not saved:", error instanceof Error ? error.name : "UnknownError");
        if (owner.current !== client) return false;
        done();
        const latest = await client.load().catch((reloadError: unknown) => {
          console.warn("[desktop] Desktop preferences failed to reload:", reloadError instanceof Error ? reloadError.name : "UnknownError");
          return null;
        });
        if (latest && !confirm(latest, client)) return false;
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
