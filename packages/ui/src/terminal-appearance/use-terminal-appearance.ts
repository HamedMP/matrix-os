// The account terminal appearance on a client (spec 2772 T3, UX "Optimistic UI").
// Changes apply at once, then PATCH with baseRevision. On a 409 the user's
// value stays and a conflict is offered: keep mine (re-apply on the latest
// revision) or use theirs. Local state clears only after the server confirms.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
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

function newMutationId(): string {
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

/**
 * Everything the hook keeps between renders: the shown state, the last server
 * document and the unsaved edits. A surface where several windows take turns
 * owning the look passes one long-lived session, so queued edits and an open
 * conflict survive a change of owner instead of living in the closed window.
 */
export interface TerminalAppearanceSession {
  state: TerminalAppearanceState;
  server: TerminalAppearanceDocument | null;
  // Writes are serialized: `sending` is the one write in flight, `queued` holds
  // edits made since. Each write uses the revision the previous one returned,
  // so quick changes are neither lost nor turned into a false conflict.
  sending: TerminalAppearancePatch | null;
  queued: TerminalAppearancePatch | null;
  // Set on a 409: queued edits wait for keep mine or use theirs.
  held: boolean;
  retry: { baseRevision: number; mutationId: string; patch: TerminalAppearancePatch } | null;
  /** Mounted hooks reading this session; one per mounted owner. */
  readonly listeners: Set<() => void>;
}

export function createTerminalAppearanceSession(): TerminalAppearanceSession {
  return { state: { status: "loading" }, server: null, sending: null, queued: null, held: false, retry: null, listeners: new Set() };
}

/** Forgets the loaded document so the next owner loads afresh; unsaved edits and an open conflict stay. */
export function resetTerminalAppearanceSession(session: TerminalAppearanceSession): void {
  session.server = null;
  setSessionState(session, { status: "loading" });
}

function setSessionState(
  session: TerminalAppearanceSession,
  next: TerminalAppearanceState | ((current: TerminalAppearanceState) => TerminalAppearanceState),
): void {
  session.state = typeof next === "function" ? next(session.state) : next;
  for (const listener of session.listeners) listener();
}

export function useTerminalAppearance(
  request: AppearanceRequest,
  options: {
    refreshOnFocus?: boolean;
    session?: TerminalAppearanceSession;
    /** Subscribes to the gateway's `terminal-appearance:changed` announcements (revision only). */
    changes?: (onChange: (revision: number) => void) => () => void;
  } = {},
) {
  const [ownSession] = useState(createTerminalAppearanceSession);
  const session = options.session ?? ownSession;
  const subscribe = useCallback((listener: () => void) => {
    session.listeners.add(listener);
    return () => { session.listeners.delete(listener); };
  }, [session]);
  const state = useSyncExternalStore(subscribe, () => session.state, () => session.state);
  const setState = useCallback(
    (next: TerminalAppearanceState | ((current: TerminalAppearanceState) => TerminalAppearanceState)) => setSessionState(session, next),
    [session],
  );

  const adopt = useCallback((document: TerminalAppearanceDocument) => {
    // Revisions only grow; an older read that lands after a write never rewinds.
    if (!session.server || document.revision >= session.server.revision) session.server = document;
  }, [session]);

  const flush = useCallback(async (): Promise<void> => {
    while (!session.sending && !session.held && session.queued && session.server) {
      const patch = session.queued;
      session.sending = patch;
      session.queued = null;
      // An unknown outcome may have committed. Retry that mutation unchanged,
      // or keep its original revision when newer local edits are included.
      const retry = session.retry;
      const submission = retry?.patch === patch ? retry : {
        baseRevision: retry?.baseRevision ?? session.server.revision,
        mutationId: newMutationId(),
        patch,
      };
      const result = await patchTerminalAppearance(request, submission).catch((error: unknown) => {
        console.warn("[terminal-appearance] save failed", error instanceof Error ? error.name : "unknown_error");
        return { kind: "unavailable" as const };
      });
      session.sending = null;
      if (result.kind === "ok") {
        session.retry = null;
        adopt(result.document);
        const confirmed = session.server ?? result.document;
        // Only the edits this write carried are confirmed; later ones stay shown and go next.
        setState({
          status: "ready", appearance: overlay(confirmed.appearance, session.queued), revision: confirmed.revision,
          saving: session.queued !== null, conflict: false, error: false,
        });
        continue;
      }
      // Nothing is dropped: the failed edits go back in front of any newer ones.
      session.retry = submission;
      session.queued = session.queued ? mergeTerminalAppearancePatches(patch, session.queued) : patch;
      if (result.kind === "conflict") {
        session.held = true;
        setState((current) => (current.status === "ready" ? { ...current, saving: false, conflict: true, revision: result.latestRevision } : current));
      } else {
        // The user's value stays on screen; the next change, a refetch or keep mine retries.
        setState((current) => (current.status === "ready" ? { ...current, saving: false, error: true } : current));
      }
      return;
    }
  }, [adopt, request, session, setState]);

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
    const latest = session.server ?? document;
    // Unconfirmed local edits stay visible over a refetch, and so does an open conflict.
    const shown = overlay(latest.appearance, session.sending, session.queued);
    // Edits left unsaved by a failed write are retried now rather than shown as
    // saved: `saving` stays on until the write answers, and a failure sets the
    // warning again. A conflict still waits for keep mine or use theirs.
    const retry = session.queued !== null && !session.sending && !session.held;
    setState({
      status: "ready", appearance: shown, revision: latest.revision,
      saving: session.sending !== null || retry, conflict: session.held, error: false,
    });
    if (retry) await flush();
  }, [adopt, flush, request, session, setState]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    if (!options.refreshOnFocus) return () => controller.abort();
    const onFocus = () => { void load(); };
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); window.removeEventListener("focus", onFocus); };
  }, [load, options.refreshOnFocus]);

  // Another window or device saved: refetch when the announced revision is newer than ours.
  const { changes } = options;
  useEffect(() => {
    if (!changes) return;
    return changes((revision) => {
      if (session.server && revision <= session.server.revision) return;
      void load();
    });
  }, [changes, load, session]);

  const update = useCallback((patch: TerminalAppearancePatch) => {
    if (session.state.status !== "ready") return;
    session.queued = mergeTerminalAppearancePatches(session.queued, patch);
    setState((current) => (current.status === "ready"
      ? { ...current, appearance: applyTerminalAppearancePatch(current.appearance, patch), saving: !session.held, error: false }
      : current));
    void flush();
  }, [session, setState, flush]);

  const keepMine = useCallback(async () => {
    if (!session.queued && !session.sending) return;
    await load();
    session.retry = null;
    session.held = false;
    setState((current) => (current.status === "ready" ? { ...current, conflict: false, saving: true, error: false } : current));
    await flush();
  }, [load, flush, session, setState]);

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
    session.queued = null;
    session.retry = null;
    session.held = false;
    adopt(document);
    const latest = session.server ?? document;
    setState({
      status: "ready", appearance: overlay(latest.appearance, session.sending), revision: latest.revision,
      saving: session.sending !== null, conflict: false, error: false,
    });
  }, [adopt, request, session, setState]);

  return { state, update, keepMine, acceptTheirs, reload: load };
}
