import type { ViewId } from "@matrix-os/contracts/view-registry";
import { isMatrixClientError } from "./errors.js";

/**
 * A view's own state slot with debounced saves (spec 2773 V4). Local edits
 * show at once and are never replaced silently, and another device's changes
 * are never overwritten wholesale: on a conflict the latest server copy is
 * read and only the top-level keys this device changed (since the last copy
 * the server confirmed) are applied on top of it. Where both devices changed
 * the same key, the local value is kept and `onConflict` names those keys, so
 * the UI can show "Changed on another device · Use theirs".
 */
export const VIEW_STATE_DEBOUNCE_MS = 500;

export interface ViewStateApi {
  get(input: { view: ViewId }): Promise<{ revision: number; document: Record<string, unknown> }>;
  patch(input: { view: ViewId; baseRevision: number; document: Record<string, unknown> }): Promise<{ revision: number }>;
}

export interface ViewStateSync {
  /** The document to render: the local one while a save is pending. */
  current(): Record<string, unknown>;
  set(document: Record<string, unknown>): void;
  /** Saves now instead of waiting for the debounce. */
  flush(): Promise<void>;
  /** Replaces local state with the server copy (the "Use theirs" action). */
  useTheirs(): Promise<void>;
  dispose(): void;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Top-level keys whose value differs between two documents (added, changed or removed). */
function changedKeys(from: Record<string, unknown>, to: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((key) => !same(from[key], to[key]));
}

/** This device's changes since `base`, applied on top of `theirs`; and the keys both sides changed differently. */
export function rebaseViewState(base: Record<string, unknown>, local: Record<string, unknown>, theirs: Record<string, unknown>) {
  const merged: Record<string, unknown> = { ...theirs };
  const overlapping: string[] = [];
  for (const key of changedKeys(base, local)) {
    if (!same(theirs[key], base[key]) && !same(theirs[key], local[key])) overlapping.push(key);
    if (Object.hasOwn(local, key)) merged[key] = local[key];
    else delete merged[key];
  }
  return { merged, overlapping };
}

export function createViewStateSync(options: {
  api: ViewStateApi;
  view: ViewId;
  initial: { revision: number; document: Record<string, unknown> };
  onConflict?: (theirs: Record<string, unknown>, overlapping: string[]) => void;
  onError?: (code: string) => void;
  timers?: { setTimeout(handler: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
}): ViewStateSync {
  const timers = options.timers ?? {
    setTimeout: (handler: () => void, ms: number) => globalThis.setTimeout(handler, ms),
    clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  };
  let revision = options.initial.revision;
  let document = options.initial.document;
  /** The last copy the server confirmed: local edits are measured against it. */
  let base = options.initial.document;
  let dirty = false;
  let timer: unknown = null;
  let saving: Promise<void> | null = null;
  let disposed = false;

  const MAX_CONFLICTS = 3;
  async function save(): Promise<void> {
    let conflicts = 0;
    while (dirty && !disposed) {
      const sending = document;
      dirty = false;
      try {
        revision = (await options.api.patch({ view: options.view, baseRevision: revision, document: sending })).revision;
        base = sending;
        // An edit made while this save was in flight is saved next, not dropped (Codex P0).
        continue;
      } catch (error: unknown) {
        dirty = true;
        if (!(isMatrixClientError(error) && error.code === "conflict")) {
          options.onError?.(isMatrixClientError(error) ? error.code : "unavailable");
          return;
        }
        if (++conflicts > MAX_CONFLICTS) {
          options.onError?.("conflict");
          return;
        }
        let theirs: { revision: number; document: Record<string, unknown> };
        try {
          theirs = await options.api.get({ view: options.view });
        } catch (readError: unknown) {
          options.onError?.(isMatrixClientError(readError) ? readError.code : "unavailable");
          return;
        }
        // Rebase what this device changed onto their copy (Codex P0: never overwrite it wholesale).
        const { merged, overlapping } = rebaseViewState(base, document, theirs.document);
        revision = theirs.revision;
        base = theirs.document;
        document = merged;
        if (overlapping.length > 0) options.onConflict?.(theirs.document, overlapping);
      }
    }
  }

  function run(): Promise<void> {
    saving ??= save().finally(() => { saving = null; });
    return saving;
  }

  return {
    current: () => document,
    set(next) {
      document = next;
      dirty = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = timers.setTimeout(() => { timer = null; void run(); }, VIEW_STATE_DEBOUNCE_MS);
    },
    async flush() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
      await saving;
      await run();
    },
    async useTheirs() {
      const theirs = await options.api.get({ view: options.view });
      revision = theirs.revision;
      document = theirs.document;
      base = theirs.document;
      dirty = false;
    },
    dispose() {
      disposed = true;
      if (timer !== null) timers.clearTimeout(timer);
    },
  };
}
