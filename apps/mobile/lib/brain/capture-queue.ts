import { z } from "zod/v4";

/**
 * Captures that could not reach the computer (spec 2794 MB-B2): saved on the
 * phone at once, kept at most 50 items for 24 h, and replayed in order with
 * their clientCaptureId (the server answers a repeat with `replayed`).
 */
export const CAPTURE_QUEUE_CAP = 50;
export const CAPTURE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

export const QueuedCaptureSchema = z.object({
  clientCaptureId: z.string().uuid(),
  computerId: z.string().min(3).max(130),
  text: z.string().min(1).max(8 * 1024),
  localDate: z.string().max(10),
  localTime: z.string().max(5),
  queuedAt: z.number().int(),
}).strict();
export type QueuedCapture = z.infer<typeof QueuedCaptureSchema>;

export interface CaptureQueueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export function createCaptureQueue(storage: CaptureQueueStorage, ownerId: string, now: () => number = Date.now) {
  const key = `matrix.brain.capture-queue.${ownerId}`;
  const live = (items: QueuedCapture[]) => items.filter((item) => now() - item.queuedAt < CAPTURE_QUEUE_TTL_MS);

  async function read(): Promise<QueuedCapture[]> {
    try {
      const raw = await storage.getItem(key);
      const parsed = z.array(QueuedCaptureSchema).max(CAPTURE_QUEUE_CAP).safeParse(raw ? JSON.parse(raw) : []);
      return parsed.success ? live(parsed.data) : [];
    } catch (error: unknown) {
      console.warn("[brain] capture queue unreadable; starting empty", error instanceof Error ? error.name : typeof error);
      return [];
    }
  }

  return {
    async add(item: Omit<QueuedCapture, "queuedAt">): Promise<"queued" | "full"> {
      const items = await read();
      if (items.length >= CAPTURE_QUEUE_CAP) return "full";
      await storage.setItem(key, JSON.stringify([...items, { ...item, queuedAt: now() }]));
      return "queued";
    },
    async size(): Promise<number> {
      return (await read()).length;
    },
    /** Sends oldest first; stops at the first failure so order holds. */
    async replay(send: (item: QueuedCapture) => Promise<void>): Promise<{ sent: number; remaining: number }> {
      let items = await read();
      let sent = 0;
      while (items.length > 0) {
        try {
          await send(items[0] as QueuedCapture);
        } catch (error: unknown) {
          console.warn("[brain] capture replay paused", error instanceof Error ? error.name : typeof error);
          break;
        }
        items = items.slice(1);
        sent += 1;
        await storage.setItem(key, JSON.stringify(items));
      }
      return { sent, remaining: items.length };
    },
  };
}
