// The account terminal appearance on a client (spec 2772 T3, UX "Optimistic UI").
// Changes apply at once, then PATCH with baseRevision. On a 409 the user's
// value stays and a conflict is offered: keep mine (re-apply on the latest
// revision) or use theirs. Local state clears only after the server confirms.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyTerminalAppearancePatch,
  type TerminalAppearance,
  type TerminalAppearanceDocument,
  type TerminalAppearancePatch,
} from "@matrix-os/contracts/terminal-appearance";
import { fetchTerminalAppearance, patchTerminalAppearance, type AppearanceRequest } from "./appearance-client";

export type TerminalAppearanceState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; appearance: TerminalAppearance; revision: number; saving: boolean; conflict: boolean; error: boolean };

function mutationId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `tam_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Merges two patches; nested font and cursor fields merge too. */
export function mergeTerminalAppearancePatches(base: TerminalAppearancePatch | null, next: TerminalAppearancePatch): TerminalAppearancePatch {
  const merged: TerminalAppearancePatch = { ...base, ...next };
  if (base?.font || next.font) merged.font = { ...base?.font, ...next.font };
  if (base?.cursor || next.cursor) merged.cursor = { ...base?.cursor, ...next.cursor };
  return merged;
}

function overlay(appearance: TerminalAppearance, ...patches: Array<TerminalAppearancePatch | null>): TerminalAppearance {
  return patches.reduce<TerminalAppearance>((shown, patch) => (patch ? applyTerminalAppearancePatch(shown, patch) : shown), appearance);
}

export function useTerminalAppearance(request: AppearanceRequest, options: { refreshOnFocus?: boolean } = {}) {
  const [state, setState] = useState<TerminalAppearanceState>({ status: "loading" });
  const server = useRef<TerminalAppearanceDocument | null>(null);
  // Writes are serialized: `sending` is the one write in flight, `queued` holds
  // edits made since. Each write uses the revision the previous one returned,
  // so quick changes are neither lost nor turned into a false conflict.
  const sending = useRef<TerminalAppearancePatch | null>(null);
  const queued = useRef<TerminalAppearancePatch | null>(null);
  // Set on a 409: queued edits wait for keep mine or use theirs.
  const held = useRef(false);

  const adopt = useCallback((document: TerminalAppearanceDocument) => {
    // Revisions only grow; an older read that lands after a write never rewinds.
    if (!server.current || document.revision >= server.current.revision) server.current = document;
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    let document: TerminalAppearanceDocument | null = null;
    try {
      document = await fetchTerminalAppearance(request, signal);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      console.warn("[terminal-appearance] load failed", error instanceof Error ? error.name : "unknown_error");
    }
    if (signal?.aborted) return;
    if (!document) {
      // Keep a loaded look on a later failure; only the first load can be unavailable.
      setState((current) => (current.status === "ready" ? current : { status: "unavailable" }));
      return;
    }
    adopt(document);
    const latest = server.current ?? document;
    // Unconfirmed local edits stay visible over a refetch.
    const shown = overlay(latest.appearance, sending.current, queued.current);
    setState((current) => ({
      status: "ready", appearance: shown, revision: latest.revision,
      saving: current.status === "ready" ? current.saving : false,
      conflict: current.status === "ready" ? current.conflict : false, error: false,
    }));
  }, [adopt, request]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    if (!options.refreshOnFocus) return () => controller.abort();
    const onFocus = () => { void load(); };
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); window.removeEventListener("focus", onFocus); };
  }, [load, options.refreshOnFocus]);

  const flush = useCallback(async (): Promise<void> => {
    while (!sending.current && !held.current && queued.current && server.current) {
      const patch = queued.current;
      sending.current = patch;
      queued.current = null;
      const result = await patchTerminalAppearance(request, { baseRevision: server.current.revision, mutationId: mutationId(), patch }).catch((error: unknown) => {
        console.warn("[terminal-appearance] save failed", error instanceof Error ? error.name : "unknown_error");
        return { kind: "unavailable" as const };
      });
      sending.current = null;
      if (result.kind === "ok") {
        adopt(result.document);
        const confirmed = server.current;
        // Only the edits this write carried are confirmed; later ones stay shown and go next.
        setState({
          status: "ready", appearance: overlay(confirmed.appearance, queued.current), revision: confirmed.revision,
          saving: queued.current !== null, conflict: false, error: false,
        });
        continue;
      }
      // Nothing is dropped: the failed edits go back in front of any newer ones.
      queued.current = queued.current ? mergeTerminalAppearancePatches(patch, queued.current) : patch;
      if (result.kind === "conflict") {
        held.current = true;
        setState((current) => (current.status === "ready" ? { ...current, saving: false, conflict: true, revision: result.latestRevision } : current));
      } else {
        // The user's value stays on screen; the next change or keep mine retries.
        setState((current) => (current.status === "ready" ? { ...current, saving: false, error: true } : current));
      }
      return;
    }
  }, [adopt, request]);

  const update = useCallback((patch: TerminalAppearancePatch) => {
    if (state.status !== "ready") return;
    queued.current = mergeTerminalAppearancePatches(queued.current, patch);
    setState((current) => (current.status === "ready"
      ? { ...current, appearance: applyTerminalAppearancePatch(current.appearance, patch), saving: !held.current, error: false }
      : current));
    void flush();
  }, [state.status, flush]);

  const keepMine = useCallback(async () => {
    if (!queued.current && !sending.current) return;
    await load();
    held.current = false;
    setState((current) => (current.status === "ready" ? { ...current, conflict: false, saving: true, error: false } : current));
    await flush();
  }, [load, flush]);

  const acceptTheirs = useCallback(async () => {
    let document: TerminalAppearanceDocument | null = null;
    try {
      document = await fetchTerminalAppearance(request);
    } catch (error: unknown) {
      console.warn("[terminal-appearance] load failed", error instanceof Error ? error.name : "unknown_error");
    }
    if (!document) {
      // The other device's settings were not read: keep the conflict and the user's edits.
      setState((current) => (current.status === "ready" ? { ...current, error: true } : current));
      return;
    }
    queued.current = null;
    held.current = false;
    adopt(document);
    const latest = server.current ?? document;
    setState({
      status: "ready", appearance: overlay(latest.appearance, sending.current), revision: latest.revision,
      saving: sending.current !== null, conflict: false, error: false,
    });
  }, [adopt, request]);

  return { state, update, keepMine, acceptTheirs, reload: load };
}
