import { describe, expect, it, vi } from "vitest";
import { BRAIN_ASK_TRANSPORT_TIMEOUT_MS, graphQueryString } from "../../../packages/ui/src/brain/brain-client";
import { BrainConflictError, BrainRequestError, createBrainClient, parseSseFrames, type BrainFetch } from "../../../packages/ui/src/brain/brain-client";

const ETAG = "a".repeat(32);
const NOTE = { path: "Inbox/Idea.md", content: "server text", etag: ETAG, updatedAt: "2026-12-08T00:00:00.000Z" };

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("parseSseFrames", () => {
  it("returns complete frames and keeps a partial one", () => {
    const { frames, rest } = parseSseFrames("event: heartbeat\ndata: 2026-12-08T00:00:00Z\n\nevent: brain\ndata: {\"a\"");
    expect(frames).toEqual([{ event: "heartbeat", data: "2026-12-08T00:00:00Z" }]);
    expect(rest).toBe("event: brain\ndata: {\"a\"");
  });

  it("joins multi-line data and normalises CRLF", () => {
    const { frames, rest } = parseSseFrames("event: brain\r\ndata: one\r\ndata: two\r\n\r\n");
    expect(frames).toEqual([{ event: "brain", data: "one\ntwo" }]);
    expect(rest).toBe("");
  });

  it("keeps bare control events without data", () => {
    expect(parseSseFrames("event: resync_required\n\n").frames).toEqual([{ event: "resync_required", data: "" }]);
  });
});

describe("createBrainClient", () => {
  it("uses the published answer deadline and the shorter retrieval deadline", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      const client = createBrainClient({ fetch: async () => respond(503, { code: "unavailable" }) });
      await expect(client.ask({ question: "fixture" })).rejects.toMatchObject({ status: 503 });
      await expect(client.askSources({ question: "fixture" })).rejects.toMatchObject({ status: 503 });
      expect(BRAIN_ASK_TRANSPORT_TIMEOUT_MS).toBe(40_000);
      expect(timeout.mock.calls).toEqual([[BRAIN_ASK_TRANSPORT_TIMEOUT_MS], [15_000]]);
    } finally {
      timeout.mockRestore();
    }
  });

  it("cancels the answer and source requests when their caller stops a turn", async () => {
    const signals: AbortSignal[] = [];
    const client = createBrainClient({ fetch: async (_path, { signal }) => {
      if (!signal) throw new Error("Missing request signal");
      signals.push(signal);
      return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    } });
    const turn = new AbortController();
    const question = { question: "fixture" };
    const requests = Promise.allSettled([client.ask(question, turn.signal), client.askSources(question, turn.signal)]);
    const reason = new Error("Turn stopped");
    turn.abort(reason);
    expect(signals.map(signal => signal.reason)).toEqual([reason, reason]);
    expect(await requests).toEqual([{ status: "rejected", reason }, { status: "rejected", reason }]);
  });

  it("turns a 409 save into a conflict carrying the server copy", async () => {
    const fetch: BrainFetch = vi.fn(async () => respond(409, { error: "Conflict", code: "conflict", current: NOTE }));
    const client = createBrainClient({ fetch });
    const failure = await client.vault.write({ path: NOTE.path, content: "mine", baseEtag: "b".repeat(32) }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BrainConflictError);
    expect((failure as BrainConflictError).current).toEqual(NOTE);
  });

  it("reports a conflict on a deleted note with no current copy", async () => {
    const client = createBrainClient({ fetch: async () => respond(409, { error: "Conflict", code: "conflict", current: null }) });
    const failure = await client.vault.write({ path: NOTE.path, content: "mine", baseEtag: ETAG }).catch((error: unknown) => error);
    expect((failure as BrainConflictError).current).toBeNull();
  });

  it("keeps only allowlisted error codes", async () => {
    const known = createBrainClient({ fetch: async () => respond(503, { error: "x", code: "unavailable" }) });
    const unknown = createBrainClient({ fetch: async () => respond(500, { error: "x", code: "pg_connection_refused /home/x" }) });
    const notJson = createBrainClient({ fetch: async () => new Response("<html>", { status: 502 }) });
    await expect(known.status()).rejects.toMatchObject({ status: 503, code: "unavailable" });
    const failure = await unknown.status().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(BrainRequestError);
    expect((failure as BrainRequestError).code).toBeUndefined();
    await expect(notJson.status()).rejects.toMatchObject({ status: 502, code: undefined });
  });

  it("rejects a malformed success body instead of trusting it", async () => {
    const client = createBrainClient({ fetch: async () => respond(200, { path: "../etc/passwd.md", content: "", etag: ETAG, updatedAt: NOTE.updatedAt }) });
    await expect(client.vault.read("../etc/passwd.md")).rejects.toThrow();
  });

  it("encodes note paths into the query", async () => {
    const fetch = vi.fn<BrainFetch>(async () => respond(200, NOTE));
    await createBrainClient({ fetch }).vault.read("Projects/Trip & plans.md");
    expect(fetch.mock.calls[0]![0]).toBe("/api/brain/notes?path=Projects%2FTrip%20%26%20plans.md");
  });

  it("delivers stream events, heartbeats and resync from an SSE body", async () => {
    const encoder = new TextEncoder();
    const event = { type: "brain.note.changed", seq: "7", at: "2026-12-08T00:00:00.000Z", payload: { path: "Inbox/Idea.md", change: "updated", etag: ETAG } };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("event: heartbeat\ndata: 2026-12-08T00:00:00.000Z\n\nevent: br"));
        controller.enqueue(encoder.encode(`ain\ndata: ${JSON.stringify(event)}\n\nevent: resync_required\ndata:\n\n`));
        controller.close();
      },
    });
    const openStream = vi.fn(async () => new Response(body, { status: 200 }));
    const handlers = { onEvent: vi.fn(), onHeartbeat: vi.fn(), onResyncRequired: vi.fn(), onError: vi.fn() };
    createBrainClient({ fetch: vi.fn(), openStream }).events.subscribe("6", handlers);
    await vi.waitFor(() => expect(handlers.onError).toHaveBeenCalled());
    expect(openStream.mock.calls[0]![0]).toBe("/api/brain/events?after=6");
    expect(handlers.onHeartbeat).toHaveBeenCalledWith("2026-12-08T00:00:00.000Z");
    expect(handlers.onEvent).toHaveBeenCalledWith(event);
    expect(handlers.onResyncRequired).toHaveBeenCalledOnce();
  });
});

describe("graph and settings requests", () => {
  it("encodes the graph query with depth, type list, orphans and an optional focus", () => {
    expect(graphQueryString({ depth: 2, types: ["note", "person"], orphans: false })).toBe("depth=2&types=note%2Cperson&orphans=false");
    expect(graphQueryString({ focus: "Projects/Trip to Lisbon.md", depth: 1, types: [], orphans: true }))
      .toBe("focus=Projects%2FTrip+to+Lisbon.md&depth=1&orphans=true");
  });

  it("turns a stale pause into a conflict error the pause store reconciles", async () => {
    const fetch: BrainFetch = vi.fn(async () => new Response(JSON.stringify({ error: "x", code: "conflict", current: { paused: true, pausedAt: null, revision: 3 } }), { status: 409 }));
    const client = createBrainClient({ fetch });
    await expect(client.settings.pause(1)).rejects.toMatchObject({ status: 409, code: "conflict" });
    expect(fetch).toHaveBeenCalledWith("/api/brain/pause", expect.objectContaining({ method: "POST", body: JSON.stringify({ baseRevision: 1 }) }));
  });
});
