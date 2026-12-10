import { DropQueuedEntry, KeepQueuedEntry, OFFLINE_QUEUE_CAP, OFFLINE_QUEUE_TTL_MS, createOfflineActionQueue } from "../../lib/studio/offline-action-queue";

function memoryStorage() {
  const map = new Map<string, string>();
  return { map, getItem: async (k: string) => map.get(k) ?? null, setItem: async (k: string, v: string) => { map.set(k, v); } };
}

let counter = 0;
const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

describe("offline action queue (MB-S7)", () => {
  it("refuses approvals, permissions, race picks and terminal input", async () => {
    const queue = createOfflineActionQueue({ storage: memoryStorage(), ownerId: "u", newId });
    for (const kind of ["approve", "deny", "allow", "race_pick", "terminal_send"]) {
      await expect(queue.enqueue({ kind, computerId: "a:primary", sessionId: "s" })).resolves.toEqual({ ok: false, reason: "not_queueable" });
    }
    await expect(queue.list()).resolves.toEqual([]);
  });

  it("keeps at most 50 items", async () => {
    const queue = createOfflineActionQueue({ storage: memoryStorage(), ownerId: "u", newId });
    for (let i = 0; i < OFFLINE_QUEUE_CAP; i += 1) {
      expect((await queue.enqueue({ kind: "archive", computerId: "a:primary", sessionId: `s${i}` })).ok).toBe(true);
    }
    await expect(queue.enqueue({ kind: "archive", computerId: "a:primary", sessionId: "over" })).resolves.toEqual({ ok: false, reason: "full" });
  });

  it("drops items older than 24 h", async () => {
    let now = 0;
    const storage = memoryStorage();
    const queue = createOfflineActionQueue({ storage, ownerId: "u", newId, now: () => now });
    await queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "s", pinned: true });
    now = OFFLINE_QUEUE_TTL_MS + 1;
    await expect(queue.list()).resolves.toEqual([]);
  });

  it("replays in order with the original clientRequestId and stops at the first failure", async () => {
    const storage = memoryStorage();
    const queue = createOfflineActionQueue({ storage, ownerId: "u", newId });
    const a = await queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "1", pinned: true });
    const b = await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "2", name: "new", baseRevision: 3 });
    const c = await queue.enqueue({ kind: "archive", computerId: "a:primary", sessionId: "3" });
    const seen: string[] = [];
    const result = await queue.replay(async (entry) => {
      seen.push(entry.clientRequestId);
      if (entry.action.kind === "rename") throw new Error("network");
    });
    expect(result).toEqual({ sent: 1, remaining: 2, dropped: 0 });
    expect(seen).toEqual([a.ok && a.entry.clientRequestId, b.ok && b.entry.clientRequestId]);
    // A new queue over the same storage resumes where replay stopped, with the same ids.
    const resumed = createOfflineActionQueue({ storage, ownerId: "u", newId });
    const replayed: string[] = [];
    await resumed.replay(async (entry) => { replayed.push(entry.clientRequestId); });
    expect(replayed).toEqual([b.ok && b.entry.clientRequestId, c.ok && c.entry.clientRequestId]);
  });

  it("starts empty from corrupt storage", async () => {
    const storage = memoryStorage();
    storage.map.set("matrix.studio.offline-queue.u", "{not json");
    const queue = createOfflineActionQueue({ storage, ownerId: "u", newId });
    await expect(queue.list()).resolves.toEqual([]);
  });

  it("never loses an enqueue that races the first storage read (Greptile #4131)", async () => {
    let release!: (value: string | null) => void;
    const storage = { getItem: jest.fn(() => new Promise<string | null>((resolve) => { release = resolve; })), setItem: jest.fn(async () => undefined) };
    let n = 0;
    const queue = createOfflineActionQueue({ storage, ownerId: "u", newId: () => `00000000-0000-4000-8000-00000000000${n++}` });
    const sent: unknown[] = [];
    const replaying = queue.replay(async (entry) => { sent.push(entry.action); });
    const enqueued = queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "s1", pinned: true });
    release(null);
    await replaying;
    await enqueued;
    // Sent by the replay or still queued, exactly once: never lost.
    const queued = (await queue.list()).map((entry) => entry.action);
    expect([...sent, ...queued]).toEqual([{ kind: "pin", computerId: "a:primary", sessionId: "s1", pinned: true }]);
  });

  it("keeps one rename per session, with the latest name and the original base revision (Greptile #4131)", async () => {
    let n = 0;
    const queue = createOfflineActionQueue({ storage: { getItem: async () => null, setItem: async () => undefined }, ownerId: "u", newId: () => `00000000-0000-4000-8000-00000000000${n++}` });
    await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "one", baseRevision: 3 });
    await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "two", baseRevision: 4 });
    expect((await queue.list()).map((entry) => entry.action)).toEqual([{ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "two", baseRevision: 3 }]);
  });

  it("drops an entry the computer refuses for good and keeps replaying the rest (Greptile #4131)", async () => {
    let n = 0;
    const queue = createOfflineActionQueue({ storage: { getItem: async () => null, setItem: async () => undefined }, ownerId: "u", newId: () => `00000000-0000-4000-8000-00000000000${n++}` });
    await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "stale", baseRevision: 1 });
    await queue.enqueue({ kind: "pin", computerId: "a:mac", sessionId: "s2", pinned: true });
    const sent: string[] = [];
    const result = await queue.replay(async (entry) => {
      if (entry.action.kind === "rename") throw new DropQueuedEntry();
      sent.push(entry.action.kind);
    });
    expect(sent).toEqual(["pin"]);
    expect(result).toEqual({ sent: 1, remaining: 0, dropped: 1 });
  });

  it("keeps a still-offline computer's entry queued without holding up the others (Greptile #4131)", async () => {
    let n = 0;
    const queue = createOfflineActionQueue({ storage: { getItem: async () => null, setItem: async () => undefined }, ownerId: "u", newId: () => `00000000-0000-4000-8000-00000000000${n++}` });
    await queue.enqueue({ kind: "rename", computerId: "a:mac", sessionId: "s1", name: "later", baseRevision: 1 });
    await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s2", name: "now", baseRevision: 1 });
    const sent: string[] = [];
    await queue.replay(async (entry) => {
      if (entry.action.computerId === "a:mac") throw new KeepQueuedEntry();
      sent.push(entry.action.computerId);
    });
    expect(sent).toEqual(["a:primary"]);
    expect((await queue.list()).map((entry) => entry.action.computerId)).toEqual(["a:mac"]);
  });

  it("serializes overlapping replays so no entry is sent twice or removed unsent (Greptile #4131)", async () => {
    let n = 0;
    const queue = createOfflineActionQueue({ storage: { getItem: async () => null, setItem: async () => undefined }, ownerId: "u", newId: () => `00000000-0000-4000-8000-00000000000${n++}` });
    await queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "s1", pinned: true });
    await queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "s2", pinned: true });
    const sent: string[] = [];
    const send = async (entry: { action: { sessionId: string } }) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push(entry.action.sessionId);
    };
    await Promise.all([queue.replay(send), queue.replay(send)]);
    expect(sent).toEqual(["s1", "s2"]);
    expect(await queue.list()).toEqual([]);
  });

  it("keeps a rename made while that session's rename is being sent (Greptile #4131)", async () => {
    let n = 0;
    const queue = createOfflineActionQueue({ storage: { getItem: async () => null, setItem: async () => undefined }, ownerId: "u", newId: () => `00000000-0000-4000-8000-00000000000${n++}` });
    await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "one", baseRevision: 3 });
    let first = true;
    await queue.replay(async () => {
      if (!first) throw new KeepQueuedEntry();
      first = false;
      await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "two", baseRevision: 4 });
    });
    expect((await queue.list()).map((entry) => entry.action)).toEqual([{ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "two", baseRevision: 4 }]);
  });
});

describe("an edit is queued only once it is saved (Codex run 4 P1-6)", () => {
  it("reports a storage failure and keeps the edit out of the queue", async () => {
    const storage = memoryStorage();
    const queue = createOfflineActionQueue({ storage, ownerId: "u", newId });
    const setItem = storage.setItem;
    storage.setItem = async () => { throw new Error("disk full"); };
    await expect(queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "one", baseRevision: 1 })).resolves.toEqual({ ok: false, reason: "storage" });
    await expect(queue.list()).resolves.toEqual([]);
    storage.setItem = setItem;
    expect((await queue.enqueue({ kind: "rename", computerId: "a:primary", sessionId: "s1", name: "two", baseRevision: 1 })).ok).toBe(true);
  });

  it("writes overlapping enqueues one at a time, so the saved queue holds both", async () => {
    const storage = memoryStorage();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writes: string[] = [];
    const setItem = storage.setItem;
    storage.setItem = async (k, v) => {
      writes.push(v);
      if (writes.length === 1) await gate;
      await setItem(k, v);
    };
    const queue = createOfflineActionQueue({ storage, ownerId: "u", newId });
    const first = queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "1", pinned: true });
    const second = queue.enqueue({ kind: "pin", computerId: "a:primary", sessionId: "2", pinned: true });
    release();
    await Promise.all([first, second]);
    expect(JSON.parse(storage.map.get("matrix.studio.offline-queue.u") ?? "[]")).toHaveLength(2);
  });
});

describe("rename refusals (Greptile #4131)", () => {
  it("treats only a definite refusal as permanent", () => {
    const { isPermanentRefusal } = require("../../lib/client");
    const { AuthenticatedRequestError } = require("../../lib/requests/http");
    expect(isPermanentRefusal(new AuthenticatedRequestError("x", 409))).toBe(true);
    expect(isPermanentRefusal(new AuthenticatedRequestError("x", 404))).toBe(true);
    expect(isPermanentRefusal(new AuthenticatedRequestError("x", 503))).toBe(false);
    expect(isPermanentRefusal(new AuthenticatedRequestError("x"))).toBe(false);
    expect(isPermanentRefusal(new TypeError("Network request failed"))).toBe(false);
  });
});
