import { describe, expect, it, vi } from "vitest";
import { BrainStore } from "../../../packages/ui/src/brain/brain-store";
import { BrainRequestError, type BrainClient, type BrainStreamHandlers } from "../../../packages/ui/src/brain/brain-client";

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
      move: vi.fn(async (input: { from: string; to: string }) => ({ from: input.from, to: input.to, rewrittenNotes: 2, rewrittenLinks: 3, skippedNotes: ["Inbox/Busy.md"] })),
    },
    notes: { backlinks: vi.fn(), linkMentions: vi.fn() },
    search: vi.fn(),
    index: vi.fn(async () => ({ mode: "polling" as const, indexed: 4, limitReached: false })),
    graph: vi.fn(),
    settings: {
      get: vi.fn(async () => ({ paused: false, pausedAt: null, revision: 1 })),
      pause: vi.fn(async (base: number) => ({ paused: true, pausedAt: at, revision: base + 1 })),
      resume: vi.fn(async (base: number) => ({ paused: false, pausedAt: null, revision: base + 1 })),
    },
    privacy: vi.fn(),
    daily: { get: vi.fn(), open: vi.fn() },
    captures: { create: vi.fn(), undo: vi.fn(), detect: vi.fn() },
    askSources: vi.fn(),
    ask: vi.fn(),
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
  const retryable = [new BrainRequestError(503, "unavailable"), new BrainRequestError(409, "conflict")];
  it.each(retryable)("retains the original Undo offer after $status and retries it once", async (failure) => {
    const h = harness();
    await h.store.deleteNote("Inbox/Idea.md");
    const pending = h.store.getState().pendingDelete;
    vi.mocked(h.client.vault.restore).mockRejectedValueOnce(failure);
    await h.store.undoDelete();
    expect(h.store.getState().pendingDelete).toEqual(pending);
    expect(h.store.getState().actionError).toBeTruthy();
    await Promise.all([h.store.undoDelete(), h.store.undoDelete()]);
    expect(h.client.vault.restore).toHaveBeenCalledTimes(2);
    expect(h.store.getState()).toMatchObject({ pendingDelete: null, actionError: null, openPath: "Inbox/Idea.md" });
    h.store.dispose();
  });

  it("does not revive an expired Undo or overwrite a newer offer after a late failure", async () => {
    const h = harness();
    for (const newer of [false, true]) {
      await h.store.deleteNote("Inbox/Idea.md");
      const restore = Promise.withResolvers<{ path: string }>();
      vi.mocked(h.client.vault.restore).mockReturnValueOnce(restore.promise);
      const attempt = h.store.undoDelete();
      if (newer) await h.store.deleteNote("Inbox/New.md");
      else h.advance(5_000);
      restore.reject(new BrainRequestError(503, "unavailable"));
      await attempt;
      expect(h.store.getState().pendingDelete?.path).toBe(newer ? "Inbox/New.md" : undefined);
    }
    h.store.dispose();
  });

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

describe("BrainStore rename and index state", () => {
  it("loads the index state and renames the open note with its etag, reporting rewritten links", async () => {
    const h = harness();
    await h.store.start();
    expect(h.store.getState().index).toEqual({ mode: "polling", indexed: 4, limitReached: false });
    await h.store.openNote("Inbox/Idea.md");
    await h.store.renameNote("Better idea");
    expect(h.client.vault.move).toHaveBeenCalledWith({ from: "Inbox/Idea.md", to: "Inbox/Better idea.md", baseEtag: ETAG });
    expect(h.store.getState().notice).toBe("Renamed · 3 links updated in 2 notes · not changed: Inbox/Busy");
    expect(h.store.getState().openPath).toBe("Inbox/Better idea.md");
    h.advance(5_000);
    expect(h.store.getState().notice).toBeNull();
  });

  it("refuses names with a folder separator without calling the server", async () => {
    const h = harness();
    await h.store.start();
    await h.store.openNote("Inbox/Idea.md");
    await h.store.renameNote("../escape");
    expect(h.client.vault.move).not.toHaveBeenCalled();
    expect(h.store.getState().actionError).toBeTruthy();
  });
});

describe("BrainStore navigation", () => {
  it("opens the day's note inside the daily view, and a tree note in the note view", async () => {
    const h = harness();
    h.store.showDaily("2026-12-08");
    await h.store.openNote("Daily/2026-12-08.md", "daily");
    expect(h.store.getState()).toMatchObject({ view: "daily", dailyDate: "2026-12-08", openPath: "Daily/2026-12-08.md" });
    await h.store.openNote("Inbox/Idea.md");
    expect(h.store.getState().view).toBe("note");
  });

  it("asks again for a repeated question, scoped when asked about a note", () => {
    const h = harness();
    h.store.showAsk("passport");
    const first = h.store.getState().ask!;
    h.store.showAsk("passport");
    expect(h.store.getState().ask!.nonce).toBe(first.nonce + 1);
    h.store.showAsk("", { kind: "note", path: "Areas/Travel.md" });
    expect(h.store.getState()).toMatchObject({ view: "ask", ask: { question: "", scope: { kind: "note", path: "Areas/Travel.md" } } });
  });
});

describe("BrainStore views and pause wiring", () => {
  it("switches to the graph and privacy views and back", async () => {
    const h = harness();
    await h.store.start();
    h.store.showView("graph");
    expect(h.store.getState().view).toBe("graph");
    h.store.showView("privacy");
    expect(h.store.getState().view).toBe("privacy");
    h.store.showNotes();
    expect(h.store.getState().view).toBe("note");
    h.store.dispose();
  });

  it("loads pause settings on start and follows a brain.paused event from another surface", async () => {
    const h = harness();
    await h.store.start();
    await Promise.resolve();
    expect(h.store.pause.getState().settings).toEqual({ paused: false, pausedAt: null, revision: 1 });
    h.stream()!.onEvent({ type: "brain.paused", seq: "9", at, payload: { paused: true, revision: 2 } });
    expect(h.store.pause.getState().settings).toMatchObject({ paused: true, revision: 2 });
    expect(h.store.getState().changeSeq).toBe(0);
    h.store.dispose();
  });
});
