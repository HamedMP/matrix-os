import { useEffect, useSyncExternalStore } from "react";
import type { MatrixOSOfficeHome, OfficeHomeItem, OfficeHomeThumbnail } from "../../matrix-os";

const THUMBNAIL_CONCURRENCY = 2; // The bridge admits four calls per app, including list and mutations.
const THUMBNAIL_MEMORY_MAX = 96;
const THUMBNAIL_LISTENERS_MAX = 32;

type App = OfficeHomeItem["app"];
type Job = { key: string; path: string; bridge: MatrixOSOfficeHome };
type Queue = { batches: Job[][]; running: Set<string> };

function createQueue(): Queue {
  return { batches: [], running: new Set() };
}

let queues: Record<App, Queue> = { docs: createQueue(), sheets: createQueue() };
const thumbnails = new Map<string, OfficeHomeThumbnail>();
const listeners = new Set<() => void>();
let version = 0;

function subscribe(listener: () => void): () => void {
  if (listeners.size < THUMBNAIL_LISTENERS_MAX) listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getVersion = () => version;
const thumbnailKey = (item: OfficeHomeItem) => `${item.app}\u0000${item.path}\u0000${item.lastEditedAt ?? ""}\u0000${item.revision}`;

function drain(app: App): void {
  const queue = queues[app];
  while (queue.running.size < THUMBNAIL_CONCURRENCY) {
    const job = queue.batches.find((batch) => batch.length > 0)?.[0];
    if (!job) return;
    for (const batch of queue.batches) {
      const index = batch.findIndex(({ key }) => key === job.key);
      if (index >= 0) batch.splice(index, 1);
    }
    queue.running.add(job.key);
    void fetchThumbnail(app, queue, job);
  }
}

async function fetchThumbnail(app: App, queue: Queue, { key, path, bridge }: Job): Promise<void> {
  try {
    const { thumbnail } = await bridge.thumbnail(path);
    if (queues[app] !== queue) return;
    thumbnails.set(key, thumbnail);
    while (thumbnails.size > THUMBNAIL_MEMORY_MAX) thumbnails.delete(thumbnails.keys().next().value!);
    version++;
    for (const listener of listeners) listener();
  } catch (error: unknown) {
    console.warn("[office-home] thumbnail unavailable", error instanceof Error ? error.name : "UnknownError");
  } finally {
    queue.running.delete(key);
    if (queues[app] === queue) drain(app);
  }
}

export function useThumbnails(officeHome: MatrixOSOfficeHome | undefined, items: readonly OfficeHomeItem[]): Record<string, OfficeHomeThumbnail | null> {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  // Only a change in visible work starts a new batch. A failed thumbnail leaves the plain page.
  const work = JSON.stringify(items.filter((item) => item.state === "ok").slice(0, 32)
    .map((item) => [item.app, thumbnailKey(item), item.path]));
  useEffect(() => {
    if (!officeHome) return;
    const batches: Record<App, Job[]> = { docs: [], sheets: [] };
    for (const [app, key, path] of JSON.parse(work) as Array<[App, string, string]>) {
      if (!queues[app].running.has(key) && !thumbnails.has(key)) batches[app].push({ key, path, bridge: officeHome });
    }
    const registered = queues;
    for (const app of ["docs", "sheets"] as const) {
      if (batches[app].length && registered[app].batches.length < THUMBNAIL_LISTENERS_MAX) registered[app].batches.push(batches[app]);
      drain(app);
    }
    return () => {
      for (const app of ["docs", "sheets"] as const) {
        const index = registered[app].batches.indexOf(batches[app]);
        if (index >= 0) registered[app].batches.splice(index, 1);
      }
    };
  }, [officeHome, work]);
  return Object.fromEntries(items.map((item) => [item.id, thumbnails.get(thumbnailKey(item)) ?? null]));
}

/** Reset between tests. Replies still in flight cannot populate the replacement queues. */
export function clearHomeThumbnails(): void {
  queues = { docs: createQueue(), sheets: createQueue() };
  thumbnails.clear();
}
