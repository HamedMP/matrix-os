import { sep } from "node:path";
import { DEFAULT_VIEW_ID, type ViewId, type ViewList } from "@matrix-os/contracts/view-registry";
import { isAppManifestPath } from "../app-os/installations.js";
import { invalidateAppIndexCache } from "../app-runtime/app-index.js";
import type { Watcher } from "../watcher.js";
import { listInstalledViews } from "./installed.js";
import { listViews } from "./registry.js";

const DEBOUNCE_MS = 200;

function changedViews(previous: ViewList, current: ViewList): ViewId[] {
  // Both lists are bounded by MAX_LISTED_VIEWS.
  const before = new Map(previous.items.map((view) => [view.id, JSON.stringify(view)]));
  const after = new Map(current.items.map((view) => [view.id, JSON.stringify(view)]));
  const changed: ViewId[] = [];
  for (const [view, summary] of after) if (summary !== before.get(view)) changed.push(view);
  for (const view of before.keys()) if (!after.has(view)) changed.push(view);
  if (changed.length) return changed;
  // A reorder or a changed exclusion still invalidates the list, even if
  // no particular installed view can be named in the event.
  const reordered = previous.items.some((item, index) => item.id !== current.items[index]?.id);
  return reordered || JSON.stringify(previous.excluded) !== JSON.stringify(current.excluded) ? [DEFAULT_VIEW_ID] : [];
}

/** Reuse the gateway's home watcher and compare what views.list exposes. */
export function watchInstalledViews(options: {
  homePath: string;
  watcher: Watcher;
  ready: Promise<void>;
  changed: (views: ViewId[]) => void;
}) {
  let previous: ViewList | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | null = null;
  let pending = false;
  let closed = false;

  function refresh() {
    if (closed) return;
    if (active) {
      pending = true;
      return active;
    }
    active = options.ready.then(async () => {
      if (closed) return;
      invalidateAppIndexCache();
      const current = await listViews({
        disabled: async () => new Set(),
        installed: () => listInstalledViews(options.homePath),
      });
      if (closed) return;
      const changed = previous ? changedViews(previous, current) : [];
      previous = current;
      if (changed.length) options.changed(changed);
    }).catch((error: unknown) => {
      console.warn("[views] installed list refresh failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => {
      active = null;
      if (pending) {
        pending = false;
        refresh();
      }
    });
    return active;
  }

  function schedule() {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, DEBOUNCE_MS);
    timer.unref();
  }

  const stop = options.watcher.on(({ path }) => {
    if (path.startsWith(`apps${sep}`) && isAppManifestPath(path)) schedule();
  });
  const ready = refresh();

  return {
    ready,
    refresh: schedule,
    async close() {
      closed = true;
      clearTimeout(timer);
      stop();
      await active;
    },
  };
}
