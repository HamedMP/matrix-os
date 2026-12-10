import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forwardToDoor } from "./door-forward";

describe("forwardToDoor (studio:// → door)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("gives up when the door doesn't answer in time", async () => {
    let seen: AbortSignal | undefined;
    const fetchFn = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      seen = init.signal ?? undefined;
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    }));
    const pending = forwardToDoor(fetchFn, "http://door/api/x", { method: "GET" }, 1_000);
    const outcome = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(1_000);
    await outcome;
    expect(seen?.aborted).toBe(true);
  });

  it("keeps a streaming reply (chat events, theme events) open past the deadline once the door answered", async () => {
    let seen: AbortSignal | undefined;
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      seen = init.signal ?? undefined;
      return new Response("data: hi\n\n", { headers: { "content-type": "text/event-stream" } });
    });
    const response = await forwardToDoor(fetchFn, "http://door/api/chats/events", { method: "GET" }, 1_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen?.aborted).toBe(false);
    expect(await response.text()).toBe("data: hi\n\n");
  });
});
