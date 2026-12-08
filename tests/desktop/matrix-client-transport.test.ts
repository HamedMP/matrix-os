import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../desktop/src/shared/app-error";
import { MAX_STREAM_MS } from "@matrix-os/client";
import { ELECTRON_STREAM_HEADER_TIMEOUT_MS, electronFetch, matrixClientFor } from "../../desktop/src/renderer/src/lib/matrix-client";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";

function fakeApi(over: Partial<ApiClient> = {}): ApiClient {
  return {
    get: vi.fn(async () => ({ items: [] })), post: vi.fn(async () => ({ ok: true, result: {} })), delete: vi.fn(async () => ({})),
    openStream: vi.fn(async () => new Response("", { headers: { "content-type": "text/event-stream" } })),
    getText: vi.fn(), getBlob: vi.fn(), postBytes: vi.fn(), patch: vi.fn(), put: vi.fn(), putBytes: vi.fn(), putText: vi.fn(),
    forRuntime: vi.fn(), forSession: vi.fn(), baseUrl: "https://app.matrix-os.com", ...over,
  } as unknown as ApiClient;
}

describe("Electron @matrix-os/client transports (Codex P1)", () => {
  // Fault: platform calls went to the renderer's file: origin, so Connect your agent had no computers.
  it("sends platform operations through the signed-in client", async () => {
    const post = vi.fn(async () => ({ ok: true, result: { items: [{ handle: "me", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/me", capabilities: [] }], nextCursor: null } }));
    const api = fakeApi({ post: post as never });
    const page = await matrixClientFor(api).computers.list({});
    expect(post).toHaveBeenCalledWith("/api/v1/computers.list", expect.anything(), expect.anything());
    expect(page.items[0]!.runtimeSlot).toBe("primary");
  });

  // Fault: themes.events was a no-op on Electron (no gateway URL), so other devices' theme changes never arrived.
  it("opens event streams through the signed-in client", async () => {
    const openStream = vi.fn(async () => new Response("", { headers: { "content-type": "text/event-stream" } }));
    const api = fakeApi({ openStream: openStream as never });
    const response = await electronFetch(api)("/api/v1/stream/themes.events?after=e1.2", { headers: { accept: "text/event-stream" } });
    expect(openStream).toHaveBeenCalledWith("/api/v1/stream/themes.events?after=e1.2", expect.objectContaining({ accept: "text/event-stream" }));
    expect(response.headers.get("content-type")).toBe("text/event-stream");
  });

  // Codex re-review P1: closing Appearance aborted the SDK subscription, but the signal never reached
  // the ApiClient, so the connection stayed open and the 10 s JSON deadline cut the stream short.
  it("forwards the caller's cancellation to the stream and gives it a stream lifetime", async () => {
    let seen: { signal?: AbortSignal; timeoutMs?: number } = {};
    const openStream = vi.fn(async (_path: string, options: { signal?: AbortSignal; timeoutMs?: number }) => {
      seen = options;
      return new Response("", { headers: { "content-type": "text/event-stream" } });
    });
    const api = fakeApi({ openStream: openStream as never });
    const caller = new AbortController();
    await electronFetch(api)("/api/v1/stream/themes.events", { headers: { accept: "text/event-stream" }, signal: caller.signal });
    expect(seen.timeoutMs).toBe(MAX_STREAM_MS);
    expect(seen.signal?.aborted).toBe(false);
    caller.abort();
    expect(seen.signal?.aborted).toBe(true);
  });

  it("gives up on a stream whose headers never arrive", async () => {
    vi.useFakeTimers();
    try {
      const openStream = vi.fn((_path: string, options: { signal?: AbortSignal }) => new Promise<Response>((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new AppError("timeout")));
      }));
      const api = fakeApi({ openStream: openStream as never });
      const pending = electronFetch(api)("/api/v1/stream/themes.events", { headers: { accept: "text/event-stream" } });
      const outcome = expect(pending).rejects.toThrow(TypeError);
      await vi.advanceTimersByTimeAsync(ELECTRON_STREAM_HEADER_TIMEOUT_MS);
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps JSON requests and their errors to responses", async () => {
    const api = fakeApi({
      get: vi.fn(async () => ({ items: [1] })) as never,
      delete: vi.fn(async () => { throw new AppError("server", { httpStatus: 403 }); }) as never,
    });
    const fetcher = electronFetch(api);
    const ok = await fetcher("https://app.matrix-os.com/api/tokens");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ items: [1] });
    const refused = await fetcher("/api/tokens/tok_1", { method: "DELETE" });
    expect(refused.status).toBe(403);
  });
});
