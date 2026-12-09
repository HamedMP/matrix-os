import type { ViewId } from "@matrix-os/contracts/view-registry";
import { isMatrixClientError } from "./errors.js";

/**
 * A view's own state slot with debounced saves (spec 2773 V4). Local edits
 * show at once and are never replaced silently, and another device's changes
 * are never overwritten wholesale: on a conflict the latest server copy is
 * read and only the top-level keys this device changed (since the last copy
 * the server confirmed) are applied on top of it. Where both devices changed
 * the same key, the local value stays on screen but is NOT saved: the other
 * device's value stays on the server and the key is pending until the user
 * picks "Keep mine" or "Use theirs" (`onConflict` and `conflicts()` name the
 * pending keys). Every other edit keeps saving normally.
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
  /** Keys both devices changed: shown locally, not saved until resolved. */
  conflicts(): string[];
  /** "Use theirs": takes the server value for every pending key; this device's other edits stay. */
  useTheirs(): Promise<void>;
  /** "Keep mine": saves this device's value for every pending key over theirs. */
  keepMine(): Promise<void>;
  dispose(): void;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Top-level keys whose value differs between two documents (added, changed or removed). */
function changedKeys(from: Record<string, unknown>, to: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((key) => !same(from[key], to[key]));
}

/**
 * This device's changes since `base`, applied on top of `theirs`; and the keys both sides changed
 * differently. `linked` keys only make sense together (a layout's windows and taskbar order): a change
 * to one counts as a change to all of them, so they merge and conflict as one unit.
 */
export function rebaseViewState(base: Record<string, unknown>, local: Record<string, unknown>, theirs: Record<string, unknown>, linked: readonly string[] = []) {
  const merged: Record<string, unknown> = { ...theirs };
  const mine = new Set(changedKeys(base, local));
  const linkedChanged = linked.some((key) => mine.has(key));
  if (linkedChanged) for (const key of linked) mine.add(key);
  const overlapping: string[] = [];
  for (const key of mine) {
    if (!same(theirs[key], base[key]) && !same(theirs[key], local[key])) overlapping.push(key);
    if (Object.hasOwn(local, key)) merged[key] = local[key];
    else delete merged[key];
  }
  if (overlapping.some((key) => linked.includes(key))) {
    for (const key of linked) if (!overlapping.includes(key)) overlapping.push(key);
  }
  return { merged, overlapping };
}

export function createViewStateSync(options: {
  api: ViewStateApi;
  view: ViewId;
  initial: { revision: number; document: Record<string, unknown> };
  /** Top-level keys that merge and conflict as one unit (see `rebaseViewState`). */
  linkedKeys?: readonly string[];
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
  /** Keys both devices changed, awaiting "Keep mine" or "Use theirs" (bounded by the document's own keys). */
  let pending: string[] = [];

  /** The document to send: local edits, except pending keys, which keep the server's value. */
  function outgoing(): Record<string, unknown> {
    const out: Record<string, unknown> = { ...document };
    for (const key of pending) {
      if (Object.hasOwn(base, key)) out[key] = base[key];
      else delete out[key];
    }
    return out;
  }

  const MAX_CONFLICTS = 3;
  async function save(): Promise<void> {
    let conflicts = 0;
    while (dirty && !disposed) {
      const sending = outgoing();
      dirty = false;
      // Only pending keys differ from the server copy: nothing to write.
      if (same(sending, base)) continue;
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
        // Keys both sides changed stay pending: shown locally, never saved over theirs (re-review P0).
        const { merged, overlapping } = rebaseViewState(base, document, theirs.document, options.linkedKeys);
        revision = theirs.revision;
        base = theirs.document;
        document = merged;
        if (overlapping.length > 0) {
          pending = [...new Set([...pending, ...overlapping])];
          options.onConflict?.(theirs.document, [...pending]);
        }
      }
    }
  }

  function run(): Promise<void> {
    saving ??= save().finally(() => { saving = null; });
    return saving;
  }

  async function settle(): Promise<void> {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    await saving;
  }

  return {
    current: () => document,
    conflicts: () => [...pending],
    set(next) {
      document = next;
      dirty = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = timers.setTimeout(() => { timer = null; void run(); }, VIEW_STATE_DEBOUNCE_MS);
    },
    async flush() {
      await settle();
      await run();
    },
    async useTheirs() {
      await settle();
      const theirs = await options.api.get({ view: options.view });
      // This device's other edits are re-applied on top of theirs; pending keys take their value.
      const mine: Record<string, unknown> = { ...document };
      for (const key of pending) {
        if (Object.hasOwn(base, key)) mine[key] = base[key];
        else delete mine[key];
      }
      // A key both devices changed since (re-review 2 P0) becomes the new pending overlap, never saved over theirs.
      const { merged, overlapping } = rebaseViewState(base, mine, theirs.document, options.linkedKeys);
      document = merged;
      revision = theirs.revision;
      base = theirs.document;
      pending = overlapping;
      if (overlapping.length > 0) options.onConflict?.(theirs.document, [...overlapping]);
      dirty = !same(outgoing(), base);
      if (dirty) await run();
    },
    async keepMine() {
      await settle();
      pending = [];
      dirty = true;
      await run();
    },
    dispose() {
      disposed = true;
      if (timer !== null) timers.clearTimeout(timer);
    },
  };
}
