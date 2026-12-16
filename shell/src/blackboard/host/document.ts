/**
 * The open view as the host holds it (spec 2797 → REST, Concurrency; AGENTS.md
 * → Concurrency and UI State). `base` is the last copy the gateway confirmed
 * at `revision`; the owner's own edits sit on top of it in `local` and show at
 * once. Quick edits are saved together after a debounce as one
 * `PATCH /views/:id` with `baseRevision`.
 *
 * - A 409 reloads the newer copy and keeps the owner's edits on top of it
 *   (an edit that no longer applies is reported, never dropped silently), then
 *   saves again with the new revision.
 * - Every save checks, when it settles, that its view is still the open one.
 *   If the owner left, the save finishes in the background (refetching and
 *   retrying on a conflict) without touching what is on screen.
 * - A peer's `view.patched` applies when it is the next revision and
 *   refetches otherwise; while a save is in flight it waits for it.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { applyPatchWithInverse, BLACKBOARD_LIMITS, PatchError, type BlackboardView, type JsonPatchOp } from "@matrix-os/contracts/blackboard";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import { LOST_EDIT_MESSAGE, logFailure, UNSAVED_MESSAGE } from "../compose/messages";
import { gatewayHref } from "./gateway-href";

const TIMEOUT_MS = 10_000;
const DEBOUNCE_MS = 600;
const MAX_PENDING = 50;
const MAX_CONFLICTS = 3;

export interface LocalEdit {
  ops: readonly JsonPatchOp[];
  summary: string;
}

export interface DocumentState {
  viewId: string | null;
  base: BlackboardView | null;
  revision: number;
  local: readonly LocalEdit[];
  status: "idle" | "loading" | "ready" | "failed";
  /** A fixed message about the owner's unsaved edits, or null. */
  notice: string | null;
}

export interface ViewDocument {
  store: StoreApi<DocumentState>;
  open(viewId: string | null): Promise<void>;
  /** Refetches the open view and keeps local edits on top when its revision moved. */
  refresh(): Promise<void>;
  /** Applies at once and saves after the debounce. False when the edit does not apply. */
  edit(ops: readonly JsonPatchOp[], summary: string): boolean;
  remote(frame: { type: "view.patched"; viewId: string; revision: number; ops?: readonly JsonPatchOp[] }): void;
  dispose(): void;
}

type Outcome = { kind: "saved"; revision: number } | { kind: "conflict" } | { kind: "failed" };

const EMPTY: DocumentState = { viewId: null, base: null, revision: 0, local: [], status: "idle", notice: null };

function apply(view: BlackboardView, ops: readonly JsonPatchOp[]): BlackboardView {
  return applyPatchWithInverse(view, ops).document;
}

/** Local edits on top of `base`, each applied when it still can be. */
function rebase(base: BlackboardView, local: readonly LocalEdit[]): { view: BlackboardView; kept: LocalEdit[] } {
  let view = base;
  const kept: LocalEdit[] = [];
  for (const edit of local) {
    try {
      view = apply(view, edit.ops);
      kept.push(edit);
    } catch (error) {
      if (!(error instanceof PatchError)) throw error;
    }
  }
  return { view, kept };
}

/** What the board shows: the confirmed copy with the owner's unsaved edits on top. */
export function shownView(state: Pick<DocumentState, "base" | "local">): BlackboardView | null {
  return state.base ? rebase(state.base, state.local).view : null;
}

/** The first edits whose ops fit one PATCH. */
function batch(local: readonly LocalEdit[]): LocalEdit[] {
  const taken: LocalEdit[] = [];
  let count = 0;
  for (const edit of local) {
    if (taken.length > 0 && count + edit.ops.length > BLACKBOARD_LIMITS.maxPatchOps) break;
    taken.push(edit);
    count += edit.ops.length;
  }
  return taken;
}

export function createViewDocument(options: { gatewayUrl: string; debounceMs?: number }): ViewDocument {
  const store = createStore<DocumentState>(() => EMPTY);
  const debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> | null = null;
  let inflight: ReadonlySet<LocalEdit> = new Set();
  let stale = false;
  let conflicts = 0;
  let generation = 0;
  let loading: Promise<void> | null = null;

  const url = (viewId: string) => gatewayHref(options.gatewayUrl, `/api/blackboard/views/${encodeURIComponent(viewId)}`);

  async function fetchView(viewId: string): Promise<{ view: BlackboardView; revision: number }> {
    const response = await fetch(url(viewId), { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`View request failed (${response.status})`);
    const body = (await response.json()) as { view?: BlackboardView; revision?: unknown };
    if (!body.view || typeof body.revision !== "number") throw new Error("View reply without a view");
    return { view: body.view, revision: body.revision };
  }

  async function patch(viewId: string, baseRevision: number, edits: readonly LocalEdit[]): Promise<Outcome> {
    try {
      const response = await fetch(url(viewId), {
        method: "PATCH",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        body: JSON.stringify({
          baseRevision,
          mutationId: `m_${randomUUID().replace(/-/g, "")}`,
          ops: edits.flatMap((edit) => edit.ops),
          summary: edits.at(-1)?.summary.slice(0, 120) || "Owner edit",
        }),
      });
      if (response.status === 409) return { kind: "conflict" };
      if (!response.ok) {
        console.warn("[blackboard] view save refused:", response.status);
        return { kind: "failed" };
      }
      const body = (await response.json()) as { revision?: unknown };
      return typeof body.revision === "number" ? { kind: "saved", revision: body.revision } : { kind: "failed" };
    } catch (error) {
      logFailure("view save", error);
      return { kind: "failed" };
    }
  }

  /** Takes a newer server copy and keeps the owner's edits on top of it. */
  function adopt(latest: { view: BlackboardView; revision: number }): void {
    const { kept } = rebase(latest.view, store.getState().local);
    const lost = kept.length < store.getState().local.length;
    store.setState({ base: latest.view, revision: latest.revision, status: "ready", local: kept, ...(lost ? { notice: LOST_EDIT_MESSAGE } : {}) });
  }

  /** Saves edits of a view that is no longer open, refetching on a conflict. Never touches the store. */
  async function saveDetached(viewId: string, revision: number | null, edits: readonly LocalEdit[]): Promise<void> {
    let baseRevision = revision;
    for (let attempt = 0; attempt < MAX_CONFLICTS; attempt += 1) {
      if (baseRevision === null) {
        try {
          const latest = await fetchView(viewId);
          apply(latest.view, edits.flatMap((edit) => edit.ops));
          baseRevision = latest.revision;
        } catch (error) {
          logFailure("background save", error);
          return;
        }
      }
      const outcome = await patch(viewId, baseRevision, edits);
      if (outcome.kind !== "conflict") return;
      baseRevision = null;
    }
  }

  function schedule(): void {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void save();
    }, debounceMs);
  }

  async function settle(viewId: string, edits: readonly LocalEdit[], outcome: Outcome): Promise<void> {
    const now = store.getState();
    if (now.viewId !== viewId) {
      if (outcome.kind === "conflict") await saveDetached(viewId, null, edits);
      return;
    }
    if (outcome.kind === "saved") {
      conflicts = 0;
      let base = now.base;
      try {
        base = base ? apply(base, edits.flatMap((edit) => edit.ops)) : base;
      } catch (error) {
        if (!(error instanceof PatchError)) throw error;
        stale = true;
      }
      const saved = new Set(edits);
      const local = now.local.filter((edit) => !saved.has(edit));
      store.setState({ base, revision: outcome.revision, local, notice: null });
      if (local.length > 0) schedule();
      return;
    }
    if (outcome.kind === "failed") {
      store.setState({ notice: UNSAVED_MESSAGE });
      return;
    }
    conflicts += 1;
    try {
      const latest = await fetchView(viewId);
      if (store.getState().viewId === viewId) adopt(latest);
    } catch (error) {
      logFailure("conflict reload", error);
    }
    if (conflicts < MAX_CONFLICTS) schedule();
    else store.setState({ notice: UNSAVED_MESSAGE });
  }

  async function save(): Promise<void> {
    if (saving) return;
    const state = store.getState();
    if (!state.viewId || !state.base || state.local.length === 0) return;
    const viewId = state.viewId;
    const edits = batch(state.local);
    inflight = new Set(edits);
    saving = patch(viewId, state.revision, edits)
      .then((outcome) => settle(viewId, edits, outcome))
      .finally(() => {
        saving = null;
        inflight = new Set();
      });
    await saving;
    if (stale) {
      stale = false;
      await refresh();
    }
  }

  async function refresh(): Promise<void> {
    const viewId = store.getState().viewId;
    if (!viewId) return;
    if (saving) {
      stale = true;
      return;
    }
    const opened = generation;
    let latest: { view: BlackboardView; revision: number };
    try {
      latest = await fetchView(viewId);
    } catch (error) {
      logFailure("view refresh", error);
      return;
    }
    const now = store.getState();
    if (opened !== generation || now.viewId !== viewId) return;
    if (saving) {
      stale = true;
      return;
    }
    if (now.base && latest.revision === now.revision) return;
    adopt(latest);
  }

  async function open(viewId: string | null): Promise<void> {
    const current = store.getState();
    if (current.viewId === viewId && current.status !== "failed") return current.status === "loading" && loading ? loading : undefined;
    if (timer) clearTimeout(timer);
    timer = null;
    const pending = current.local.filter((edit) => !inflight.has(edit));
    if (current.viewId && pending.length > 0) void saveDetached(current.viewId, current.revision, pending);
    const opened = ++generation;
    conflicts = 0;
    stale = false;
    store.setState({ ...EMPTY, viewId, status: viewId ? "loading" : "idle" });
    if (!viewId) return;
    loading = fetchView(viewId).then(
      (latest) => {
        if (opened === generation) store.setState({ base: latest.view, revision: latest.revision, status: "ready" });
      },
      (error: unknown) => {
        logFailure("view load", error);
        if (opened === generation) store.setState({ status: "failed" });
      },
    );
    return loading;
  }

  function edit(ops: readonly JsonPatchOp[], summary: string): boolean {
    const state = store.getState();
    const shown = shownView(state);
    if (!shown || state.local.length >= MAX_PENDING) return false;
    try {
      apply(shown, ops);
    } catch (error) {
      if (error instanceof PatchError) return false;
      throw error;
    }
    store.setState({ local: [...state.local, { ops, summary }], notice: null });
    schedule();
    return true;
  }

  function remote(frame: { viewId: string; revision: number; ops?: readonly JsonPatchOp[] }): void {
    const state = store.getState();
    if (frame.viewId !== state.viewId || !state.base || frame.revision <= state.revision) return;
    if (saving) {
      stale = true;
      return;
    }
    if (frame.ops && frame.revision === state.revision + 1) {
      try {
        store.setState({ base: apply(state.base, frame.ops), revision: frame.revision });
        return;
      } catch (error) {
        if (!(error instanceof PatchError)) throw error;
      }
    }
    void refresh();
  }

  function dispose(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    const state = store.getState();
    const pending = state.local.filter((edit) => !inflight.has(edit));
    if (state.viewId && pending.length > 0) void saveDetached(state.viewId, state.revision, pending);
  }

  return { store, open, refresh, edit, remote, dispose };
}
