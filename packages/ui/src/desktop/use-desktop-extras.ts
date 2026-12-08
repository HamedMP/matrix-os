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
  const stateRef = useRef<OsViewStateWithExtrasResponse | null>(null);
  const writes = useRef(0);

  useEffect(() => {
    if (!client) {
      setStatus("unavailable");
      return;
    }
    const controller = new AbortController();
    void client.load(controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      // An in-flight optimistic write wins over an older read.
      if (writes.current > 0 && loaded && stateRef.current && loaded.revision < stateRef.current.revision) return;
      stateRef.current = loaded;
      setState(loaded);
      setStatus(loaded ? "ready" : "unavailable");
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[desktop] Desktop preferences failed to load:", error instanceof Error ? error.name : "UnknownError");
      setStatus((current) => current === "ready" ? current : "error");
    });
    return () => controller.abort();
  }, [client, reloadKey]);

  const update = useCallback(async (build: DesktopPatchBuilder): Promise<boolean> => {
    const base = stateRef.current;
    if (!client || !base) return false;
    const optimistic = applyLocally(base, build);
    stateRef.current = optimistic;
    setState(optimistic);
    writes.current += 1;
    try {
      const committed = await client.update(base, build);
      stateRef.current = committed;
      setState(committed);
      return true;
    } catch (error: unknown) {
      console.warn("[desktop] Desktop change was not saved:", error instanceof Error ? error.name : "UnknownError");
      const latest = await client.load().catch((reloadError: unknown) => {
        console.warn("[desktop] Desktop preferences failed to reload:", reloadError instanceof Error ? reloadError.name : "UnknownError");
        return null;
      });
      if (latest) {
        stateRef.current = latest;
        setState(latest);
      }
      return false;
    } finally {
      writes.current -= 1;
    }
  }, [client]);

  return { status, state, update };
}
