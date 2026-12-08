import { BRAIN_CAPTURE_QUEUE_MAX, type BrainCapture, type BrainCaptureInput } from "@matrix-os/contracts/brain";
import { BrainRequestError } from "./brain-client.js";

export type QueuedCaptureInput = BrainCaptureInput & { clientCaptureId: string };

export interface QueuedCapture {
  input: QueuedCaptureInput;
  queuedAt: string;
}

/** Where queued captures survive a reload. */
export interface CaptureQueueStorage {
  load(): Promise<QueuedCapture[]>;
  save(items: readonly QueuedCapture[]): Promise<void>;
}

export function memoryCaptureStorage(initial: QueuedCapture[] = []): CaptureQueueStorage {
  let items = [...initial];
  return {
    load: async () => [...items],
    save: async (next) => { items = [...next]; },
  };
}

const DB_NAME = "matrix-brain";
const STORE = "capture-queue";
const KEY = "queue";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

/** IndexedDB storage for the browser and Electron renderer; null where IndexedDB is missing. */
export function indexedDbCaptureStorage(scope: string): CaptureQueueStorage | null {
  if (typeof indexedDB === "undefined") return null;
  const key = `${KEY}:${scope}`;
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opened = null; reject(req.error ?? new Error("IndexedDB open failed")); };
    });
    return opened;
  };
  return {
    async load() {
      const db = await open();
      const value = await request(db.transaction(STORE, "readonly").objectStore(STORE).get(key));
      return Array.isArray(value) ? (value as QueuedCapture[]).slice(0, BRAIN_CAPTURE_QUEUE_MAX) : [];
    },
    async save(items) {
      const db = await open();
      await request(db.transaction(STORE, "readwrite").objectStore(STORE).put([...items], key));
    },
  };
}

/** A failure worth retrying later (offline, timeout, gateway down, busy); anything else is final. */
export function isRetryableCaptureError(error: unknown): boolean {
  if (error instanceof BrainRequestError) return error.status >= 500 || error.status === 429 || error.code === "capacity" || error.code === "unavailable";
  return true;
}

export type EnqueueResult = "queued" | "duplicate" | "full";

/**
 * Captures that could not be sent. Capped at 200: when full, the oldest are kept and new ones are
 * refused (the UI says so). Replay is single-flight and idempotent by `clientCaptureId`, so a
 * capture lands exactly once however often replay runs.
 */
export class BrainCaptureQueue {
  private items: QueuedCapture[] | null = null;
  private replaying: Promise<{ sent: number; kept: number; dropped: number }> | null = null;
  private readonly listeners = new Set<() => void>();
  private count = 0;

  constructor(private readonly storage: CaptureQueueStorage, private readonly max = BRAIN_CAPTURE_QUEUE_MAX) {}

  private async load(): Promise<QueuedCapture[]> {
    this.items ??= (await this.storage.load()).slice(0, this.max);
    this.setCount(this.items.length);
    return this.items;
  }

  private setCount(count: number): void {
    if (count === this.count) return;
    this.count = count;
    for (const listener of this.listeners) listener();
  }

  private async persist(items: QueuedCapture[]): Promise<void> {
    this.items = items;
    this.setCount(items.length);
    await this.storage.save(items);
  }

  get size(): number {
    return this.count;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async enqueue(input: QueuedCaptureInput, now = new Date()): Promise<EnqueueResult> {
    const items = await this.load();
    if (items.some((item) => item.input.clientCaptureId === input.clientCaptureId)) return "duplicate";
    if (items.length >= this.max) return "full";
    await this.persist([...items, { input, queuedAt: now.toISOString() }]);
    return "queued";
  }

  /** Sends every queued capture once, oldest first; stops at the first retryable failure. */
  replay(send: (input: QueuedCaptureInput) => Promise<BrainCapture>): Promise<{ sent: number; kept: number; dropped: number }> {
    this.replaying ??= (async () => {
      let sent = 0;
      let dropped = 0;
      const items = [...(await this.load())];
      while (items.length > 0) {
        const next = items[0]!;
        try {
          await send(next.input);
          sent++;
        } catch (error: unknown) {
          if (isRetryableCaptureError(error)) break;
          // A capture the server refuses (invalid, too large) would fail forever; drop it.
          console.warn("[brain] dropped a queued capture the server refused:", error instanceof BrainRequestError ? error.code ?? error.status : "error");
          dropped++;
        }
        items.shift();
        await this.persist([...items]);
      }
      return { sent, kept: items.length, dropped };
    })().finally(() => { this.replaying = null; });
    return this.replaying;
  }
}
