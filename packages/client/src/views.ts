import type { ViewId } from "@matrix-os/contracts/view-registry";
import { isMatrixClientError } from "./errors.js";

/**
 * A view's own state slot with debounced saves (spec 2773 V4). Local edits
 * show at once and are never replaced silently: on a conflict the latest
 * server copy is read, the local document is written over it, and
 * `onConflict` lets the UI show "Changed on another device · Use theirs".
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

export function createViewStateSync(options: {
  api: ViewStateApi;
  view: ViewId;
  initial: { revision: number; document: Record<string, unknown> };
  onConflict?: (theirs: Record<string, unknown>) => void;
  onError?: (code: string) => void;
  timers?: { setTimeout(handler: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
}): ViewStateSync {
  const timers = options.timers ?? {
    setTimeout: (handler: () => void, ms: number) => globalThis.setTimeout(handler, ms),
    clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
  };
  let revision = options.initial.revision;
  let document = options.initial.document;
  let dirty = false;
  let timer: unknown = null;
  let saving: Promise<void> | null = null;
  let disposed = false;

  const MAX_CONFLICT_RETRIES = 3;
  async function save(): Promise<void> {
    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      if (!dirty || disposed) return;
      const sending = document;
      dirty = false;
      try {
        revision = (await options.api.patch({ view: options.view, baseRevision: revision, document: sending })).revision;
        return;
      } catch (error: unknown) {
        dirty = true;
        if (!(isMatrixClientError(error) && error.code === "conflict")) {
          options.onError?.(isMatrixClientError(error) ? error.code : "unavailable");
          return;
        }
        try {
          const theirs = await options.api.get({ view: options.view });
          revision = theirs.revision;
          options.onConflict?.(theirs.document);
        } catch (readError: unknown) {
          options.onError?.(isMatrixClientError(readError) ? readError.code : "unavailable");
          return;
        }
        // Keep the user's edit: the loop writes it again on top of the latest revision.
      }
    }
    options.onError?.("conflict");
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
      dirty = false;
    },
    dispose() {
      disposed = true;
      if (timer !== null) timers.clearTimeout(timer);
    },
  };
}
