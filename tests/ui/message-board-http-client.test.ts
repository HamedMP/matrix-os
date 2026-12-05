import { describe, expect, it, vi } from "vitest";
import { MessageBoardError } from "../../packages/ui/src/message-board/client";
import { createHttpMessageBoardClient, type BoardEventsSocket } from "../../packages/ui/src/message-board/http-client";

const root = { id: "msg_root12345678", channel: "security/findings", text: "Finding", re: null, replyTo: null, by: { id: "user:o", kind: "user", name: "O" }, labels: {}, reactions: [], revision: 1, createdAt: "2026-11-20T10:00:00.000Z" };

function fetcher(responses: Array<[number, unknown]>) {
  const calls: Array<{ url: string; method: string; body: unknown; signal: unknown }> = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, method: String(init.method), body: init.body ? JSON.parse(String(init.body)) : undefined, signal: init.signal });
    const [status, body] = responses.shift() ?? [200, {}];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe("HTTP message board client", () => {
  it("calls the board routes with the board name, a timeout and the thread's channel for replies", async () => {
    const { fn, calls } = fetcher([
      [200, { threads: [{ root, replyCount: 0, latestReply: null, lastActivityAt: root.createdAt, task: null, unread: false }] }],
      [201, { message: { ...root, id: "msg_reply1234567", re: root.id } }],
      [200, { ok: true }],
    ]);
    const client = createHttpMessageBoardClient({ baseUrl: "https://app.example/vm/me/", fetch: fn });
    await client.listThreads("Ops", "security/");
    await client.reply("Ops", root.id, { text: "On it" });
    await client.blockTask("Ops", root.id, "Need approval", "needs_input");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://app.example/vm/me/api/board/threads?channel=security%2F&limit=200&board=Ops",
      "POST https://app.example/vm/me/api/board/messages?board=Ops",
      `POST https://app.example/vm/me/api/board/tasks/${root.id}/block?board=Ops`,
    ]);
    expect(calls[1]!.body).toEqual({ channel: "security/findings", text: "On it", re: root.id });
    expect(calls[2]!.body).toEqual({ reason: "Need approval", kind: "needs_input" });
    expect(calls.every((call) => call.signal instanceof AbortSignal)).toBe(true);
  });

  it("sends filters and the Tasks view to the board so it filters before its limit", async () => {
    const { fn, calls } = fetcher([[200, { threads: [] }]]);
    const client = createHttpMessageBoardClient({ baseUrl: "http://gw", fetch: fn });
    await client.listThreads("General", "dev", { label: "kind=bug", author: "agent:a", text: "login", taskState: "ready", tasksOnly: true, limit: 300 });
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/board/threads");
    expect(Object.fromEntries(url.searchParams)).toEqual({ channel: "dev", label: "kind=bug", by: "agent:a", text: "login", taskState: "ready", kind: "tasks", limit: "300", board: "General" });
  });

  it("creates tasks through /tasks and maps failures to stable reasons only", async () => {
    const { fn, calls } = fetcher([
      [201, { root, task: { state: "ready" } }],
      [409, { error: "Someone else holds this task.", reason: "task_claimed" }],
      [500, { error: "SELECT * FROM board /private" }],
      [404, { error: "Not found." }],
    ]);
    const client = createHttpMessageBoardClient({ baseUrl: "http://gw", fetch: fn });
    expect((await client.post("General", { channel: "dev", text: "Fix", task: { forProfile: "reviewer" } })).id).toBe(root.id);
    expect(calls[0]).toMatchObject({ url: "http://gw/api/board/tasks?board=General", body: { channel: "dev", text: "Fix", forProfile: "reviewer" } });
    await expect(client.claimTask("General", root.id)).rejects.toMatchObject({ reason: "task_claimed" });
    const failure = await client.listChannels("General").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MessageBoardError);
    expect((failure as MessageBoardError).reason).toBe("unavailable");
    expect(String((failure as Error).message)).not.toContain("private");
    // Watchers and schedules arrive in a later layer: a missing route is an empty list.
    expect(await client.listWatchers("General")).toEqual([]);
  });

  it("streams live events, pings, and resumes from the last cursor after a drop", async () => {
    vi.useFakeTimers();
    try {
      const sockets: Array<BoardEventsSocket & { url: string; sent: string[] }> = [];
      const urls: Array<Record<string, string>> = [];
      const client = createHttpMessageBoardClient({
        baseUrl: "http://gw",
        fetch: fetcher([]).fn,
        eventsUrl: (query) => { urls.push(query); return `ws://gw/ws/board/events?${new URLSearchParams(query)}`; },
        createSocket: (url) => {
          const socket = { url, sent: [] as string[], send(data: string) { this.sent.push(data); }, close: vi.fn(), onopen: null, onmessage: null, onclose: null, onerror: null } as BoardEventsSocket & { url: string; sent: string[] };
          sockets.push(socket);
          return socket;
        },
      });
      const seen: string[] = [];
      const resyncs: number[] = [];
      const stop = client.subscribe("General", (event) => seen.push(event.cursor), () => resyncs.push(seen.length));
      await vi.advanceTimersByTimeAsync(0);
      const first = sockets[0]!;
      first.onopen?.({});
      first.onmessage?.({ data: JSON.stringify({ type: "ready", cursor: "4" }) });
      first.onmessage?.({ data: JSON.stringify({ type: "event", event: { cursor: "5", type: "message.posted", board: "General", createdAt: "x", actor: root.by } }) });
      first.onmessage?.({ data: "{not json" });
      first.onmessage?.({ data: "null" });
      first.onmessage?.({ data: JSON.stringify({ type: "event", event: { cursor: "../6", type: "message.posted", board: "General", createdAt: "x", actor: root.by } }) });
      first.onmessage?.({ data: JSON.stringify({ type: "missed", cursor: "not-a-cursor" }) });
      expect(seen).toEqual(["5"]);
      // A (re)connect or a missed frame asks the viewer to reload everything it shows.
      expect(resyncs).toEqual([0]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(first.sent).toContain(JSON.stringify({ type: "ping" }));
      first.onclose?.({});
      await vi.advanceTimersByTimeAsync(1_000);
      expect(urls.at(-1)).toEqual({ board: "General", after: "5" });
      stop();
      expect(sockets.at(-1)!.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

// Fault detected (preview pr-3511): a board that never started looked like a passing network blip.
it("names a board that is not running instead of a retryable outage", async () => {
  const { createHttpMessageBoardClient } = await import("../../packages/ui/src/message-board/http-client");
  const { messageBoardErrorCopy } = await import("../../packages/ui/src/message-board/presentation");
  const client = createHttpMessageBoardClient({
    baseUrl: "http://gateway.test",
    fetch: (async () => Response.json({ error: "The message board is not running on this computer.", reason: "board_unavailable" }, { status: 503 })) as unknown as typeof fetch,
  });
  const failure = await client.listChannels("General").catch((error: unknown) => error);
  expect(messageBoardErrorCopy(failure)).toBe("The Message Board isn't running on this computer. Contact support if this persists.");
});
