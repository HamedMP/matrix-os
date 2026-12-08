import { describe, expect, it, vi } from "vitest";
import { BrainStore } from "../../../packages/ui/src/brain/brain-store";
import type { BrainClient, BrainStreamHandlers } from "../../../packages/ui/src/brain/brain-client";

const at = "2026-12-08T00:00:00.000Z";
const ETAG = "c".repeat(32);

function harness() {
  let now = 1_000_000;
  const timers: Array<{ due: number; run: () => void; id: number }> = [];
  let nextId = 1;
  let stream: BrainStreamHandlers | null = null;
  const client: BrainClient = {
    status: async () => ({ enabled: true, state: "ready", computerName: "Main computer", vaultPath: "~/brain", noteCount: 1, initialized: true, checkedAt: at }),
    vault: {
      tree: async (dir = "") => ({ dir, entries: [], nextCursor: null }),
      read: async (path) => ({ path, content: "hello", etag: ETAG, updatedAt: at }),
      write: vi.fn(),
      remove: vi.fn(async (path: string) => ({ path, trashPath: `.trash/${"1".repeat(8)}-1111-4111-8111-${"1".repeat(12)}`, entryId: "22222222-2222-4222-8222-222222222222", undoUntil: at })),
      restore: vi.fn(async () => ({ path: "Inbox/Idea.md" })),
    },
    events: { subscribe: (_after, handlers) => { stream = handlers; return () => { stream = null; }; } },
  };
  const store = new BrainStore(client, {
    now: () => now,
    setTimer: (run, ms) => { const id = nextId++; timers.push({ due: now + ms, run, id }); return id; },
    clearTimer: (id) => { const index = timers.findIndex((timer) => timer.id === id); if (index !== -1) timers.splice(index, 1); },
  });
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      timers.sort((a, b) => a.due - b.due);
      const next = timers[0];
      if (!next || next.due > target) break;
      timers.shift();
      now = next.due;
      next.run();
    }
    now = target;
  };
  return { store, client, advance, stream: () => stream };
}

describe("BrainStore liveness (coyote time)", () => {
  it("shows reconnecting only after 800 ms and offline only after 5 s of a dropped stream", async () => {
    const h = harness();
    await h.store.start();
    h.stream()!.onHeartbeat(at);
    expect(h.store.getState().connection).toBe("live");
    h.stream()!.onError();
    h.advance(700);
    expect(h.store.getState().connection).toBe("live");
    h.advance(200);
    expect(h.store.getState().connection).toBe("reconnecting");
    h.advance(4_500);
    expect(h.store.getState().connection).toBe("offline");
    h.store.dispose();
  });

  it("a heartbeat after reconnecting returns to live", async () => {
    const h = harness();
    await h.store.start();
    h.stream()!.onError();
    h.advance(1_500);
    expect(h.store.getState().connection).toBe("reconnecting");
    h.stream()!.onHeartbeat(at);
    expect(h.store.getState().connection).toBe("live");
    h.store.dispose();
  });
});

describe("BrainStore delete with undo", () => {
  it("clears the note only after the server confirms, and Undo restores it within 5 s", async () => {
    const h = harness();
    await h.store.start();
    await h.store.openNote("Inbox/Idea.md");
    await h.store.deleteNote("Inbox/Idea.md");
    expect(h.store.getState().openPath).toBeNull();
    expect(h.store.getState().pendingDelete?.path).toBe("Inbox/Idea.md");
    await h.store.undoDelete();
    expect(h.client.vault.restore).toHaveBeenCalledOnce();
    expect(h.store.getState().openPath).toBe("Inbox/Idea.md");
    h.store.dispose();
  });

  it("keeps the note open when the server refuses the delete", async () => {
    const h = harness();
    await h.store.start();
    await h.store.openNote("Inbox/Idea.md");
    vi.mocked(h.client.vault.remove).mockRejectedValueOnce(new Error("offline"));
    await h.store.deleteNote("Inbox/Idea.md");
    expect(h.store.getState().openPath).toBe("Inbox/Idea.md");
    expect(h.store.getState().actionError).toBeTruthy();
    h.store.dispose();
  });

  it("drops the Undo offer once the 5 s window passes", async () => {
    const h = harness();
    await h.store.start();
    await h.store.deleteNote("Inbox/Idea.md");
    h.advance(5_000);
    expect(h.store.getState().pendingDelete).toBeNull();
    h.store.dispose();
  });
});

describe("BrainStore stream rotation", () => {
  it("reconnects at once and stays live when the new stream opens inside the grace window", async () => {
    const h = harness();
    await h.store.start();
    h.stream()!.onOpen!();
    h.stream()!.onError();
    h.advance(1);
    expect(h.stream()).not.toBeNull();
    h.stream()!.onOpen!();
    h.advance(6_000);
    expect(h.store.getState().connection).toBe("live");
    h.store.dispose();
  });
});
