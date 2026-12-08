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

export function useTerminalAppearance(request: AppearanceRequest, options: { refreshOnFocus?: boolean } = {}) {
  const [state, setState] = useState<TerminalAppearanceState>({ status: "loading" });
  const server = useRef<TerminalAppearanceDocument | null>(null);
  const pending = useRef<TerminalAppearancePatch | null>(null);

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
    server.current = document;
    // A pending local edit stays visible over a refetch.
    const shown = pending.current ? applyTerminalAppearancePatch(document.appearance, pending.current) : document.appearance;
    setState((current) => ({
      status: "ready", appearance: shown, revision: document.revision,
      saving: current.status === "ready" ? current.saving : false,
      conflict: current.status === "ready" ? current.conflict : false, error: false,
    }));
  }, [request]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    if (!options.refreshOnFocus) return () => controller.abort();
    const onFocus = () => { void load(); };
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); window.removeEventListener("focus", onFocus); };
  }, [load, options.refreshOnFocus]);

  const write = useCallback(async (patch: TerminalAppearancePatch, baseRevision: number) => {
    const result = await patchTerminalAppearance(request, { baseRevision, mutationId: mutationId(), patch }).catch((error: unknown) => {
      console.warn("[terminal-appearance] save failed", error instanceof Error ? error.name : "unknown_error");
      return { kind: "unavailable" as const };
    });
    if (result.kind === "ok") {
      server.current = result.document;
      pending.current = null;
      setState({ status: "ready", appearance: result.document.appearance, revision: result.document.revision, saving: false, conflict: false, error: false });
    } else if (result.kind === "conflict") {
      setState((current) => (current.status === "ready" ? { ...current, saving: false, conflict: true, revision: result.latestRevision } : current));
    } else {
      // The user's value stays on screen; the save can be retried.
      setState((current) => (current.status === "ready" ? { ...current, saving: false, error: true } : current));
    }
  }, [request]);

  const update = useCallback((patch: TerminalAppearancePatch) => {
    if (state.status !== "ready") return;
    pending.current = { ...pending.current, ...patch, font: { ...pending.current?.font, ...patch.font }, cursor: { ...pending.current?.cursor, ...patch.cursor } };
    setState({ ...state, appearance: applyTerminalAppearancePatch(state.appearance, patch), saving: true, error: false });
    void write(pending.current, state.revision);
  }, [state, write]);

  const keepMine = useCallback(async () => {
    if (!pending.current) return;
    await load();
    if (server.current) void write(pending.current, server.current.revision);
  }, [load, write]);

  const acceptTheirs = useCallback(async () => {
    pending.current = null;
    await load();
    setState((current) => (current.status === "ready" ? { ...current, conflict: false, saving: false } : current));
  }, [load]);

  return { state, update, keepMine, acceptTheirs, reload: load };
}
