import { describe, expect, it, vi } from "vitest";
import type { BrainCapture } from "../../../packages/contracts/src/brain/index";
import { BrainRequestError } from "../../../packages/ui/src/brain/brain-client";
import { BrainCaptureQueue, memoryCaptureStorage, type QueuedCaptureInput } from "../../../packages/ui/src/brain/capture-queue";
import { BrainCaptureController } from "../../../packages/ui/src/brain/capture-controller";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const input = (n: number): QueuedCaptureInput => ({ clientCaptureId: id(n), text: `note ${n}`, channel: "app", target: { kind: "daily" }, localDate: "2026-12-08", localTime: "09:00" });
const saved = (value: QueuedCaptureInput): BrainCapture => ({
  id: value.clientCaptureId, clientCaptureId: value.clientCaptureId, status: "saved", targetPath: "Daily/2026-12-08.md",
  text: value.text, createdAt: "2026-12-08T09:00:00.000Z", undoUntil: "2026-12-08T09:00:05.000Z", replayed: false,
});

describe("Brain capture queue", () => {
  it("caps at 200, keeps the oldest and refuses new captures when full", async () => {
    const queue = new BrainCaptureQueue(memoryCaptureStorage());
    for (let n = 0; n < 200; n++) expect(await queue.enqueue(input(n))).toBe("queued");
    expect(await queue.enqueue(input(200))).toBe("full");
    expect(queue.size).toBe(200);
    const sent: string[] = [];
    await queue.replay(async (value) => { sent.push(value.clientCaptureId); return saved(value); });
    expect(sent[0]).toBe(id(0));
    expect(sent).not.toContain(id(200));
  });

  it("refuses a duplicate clientCaptureId", async () => {
    const queue = new BrainCaptureQueue(memoryCaptureStorage());
    expect(await queue.enqueue(input(1))).toBe("queued");
    expect(await queue.enqueue(input(1))).toBe("duplicate");
    expect(queue.size).toBe(1);
  });

  it("replays each capture once, even when replay is triggered twice at the same time", async () => {
    const storage = memoryCaptureStorage();
    const queue = new BrainCaptureQueue(storage);
    for (let n = 0; n < 3; n++) await queue.enqueue(input(n));
    const send = vi.fn(async (value: QueuedCaptureInput) => saved(value));
    const [first, second] = await Promise.all([queue.replay(send), queue.replay(send)]);
    expect(send).toHaveBeenCalledTimes(3);
    expect(first).toEqual({ sent: 3, kept: 0, dropped: 0 });
    expect(second).toEqual(first);
    expect(await storage.load()).toEqual([]);
    await queue.replay(send);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("keeps captures after a retryable failure and drops ones the server refuses", async () => {
    const queue = new BrainCaptureQueue(memoryCaptureStorage());
    await queue.enqueue(input(1));
    await queue.enqueue(input(2));
    const offline = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    expect(await queue.replay(offline)).toEqual({ sent: 0, kept: 2, dropped: 0 });
    const refused = vi.fn(async (value: QueuedCaptureInput) => {
      if (value.clientCaptureId === id(1)) throw new BrainRequestError(400, "invalid");
      return saved(value);
    });
    expect(await queue.replay(refused)).toEqual({ sent: 1, kept: 0, dropped: 1 });
  });

  it("survives a reload through its storage", async () => {
    const storage = memoryCaptureStorage();
    await new BrainCaptureQueue(storage).enqueue(input(7));
    const reloaded = new BrainCaptureQueue(storage);
    const send = vi.fn(async (value: QueuedCaptureInput) => saved(value));
    await reloaded.replay(send);
    expect(send).toHaveBeenCalledWith(input(7));
  });
});

describe("Brain capture controller", () => {
  function setup(create: (value: QueuedCaptureInput) => Promise<BrainCapture>) {
    const queue = new BrainCaptureQueue(memoryCaptureStorage());
    const undo = vi.fn(async (captureId: string) => ({ ...saved(input(1)), id: captureId, status: "undone" as const }));
    const client = { captures: { create: vi.fn(create), undo, detect: vi.fn() } };
    let n = 0;
    const controller = new BrainCaptureController({ client, queue, newId: () => id(++n), setTimer: () => 0, clearTimer: () => undefined });
    return { controller, client, queue, undo };
  }
  const capture = { text: "Call Sara", target: { kind: "daily" } as const, localDate: "2026-12-08", localTime: "09:15" };

  it("saves with a fresh clientCaptureId, offers Undo, and Undo calls the server", async () => {
    const h = setup(async (value) => saved(value));
    await h.controller.submit(capture);
    expect(h.client.captures.create).toHaveBeenCalledWith(expect.objectContaining({ clientCaptureId: id(1), text: "Call Sara", localDate: "2026-12-08", localTime: "09:15" }));
    expect(h.controller.getState().toast).toMatchObject({ kind: "saved", text: "Saved to Today", captureId: id(1) });
    await h.controller.undo();
    expect(h.undo).toHaveBeenCalledWith(id(1));
    expect(h.controller.getState().toast).toMatchObject({ kind: "undone" });
  });

  it("queues a capture it could not send, and refuses with a visible message when the queue is full", async () => {
    const h = setup(async () => { throw new TypeError("Failed to fetch"); });
    await h.controller.submit(capture);
    expect(h.queue.size).toBe(1);
    expect(h.controller.getState()).toMatchObject({ queued: 1, toast: { kind: "queued" } });
    const full = new BrainCaptureQueue(memoryCaptureStorage(), 1);
    await full.enqueue(input(99));
    const controller = new BrainCaptureController({ client: h.client, queue: full, newId: () => id(50), setTimer: () => 0, clearTimer: () => undefined });
    await controller.submit(capture);
    expect(controller.getState().toast?.kind).toBe("full");
  });

  it("does not queue a capture the server rejects", async () => {
    const h = setup(async () => { throw new BrainRequestError(400, "invalid"); });
    await h.controller.submit(capture);
    expect(h.queue.size).toBe(0);
    expect(h.controller.getState().toast).toMatchObject({ kind: "error", text: "That request isn't valid." });
  });
});
