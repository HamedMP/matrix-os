import { describe, expect, it, vi } from "vitest";
import { createRevocationPush } from "../../packages/platform/src/api-tokens/revocation-push.js";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";

function computer(handle: string, publicIPv4: string) {
  return { handle, publicIPv4, substrate: "vps" as const, status: "running" };
}

describe("revocation push", () => {
  it("tells every computer with its own machine token and a timeout", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const push = createRevocationPush({ platformSecret: "p".repeat(32), fetchImpl: fetch as never, sleep: async () => undefined,
      computersOf: async () => [computer("alice", "203.0.113.1"), computer("alice-build", "203.0.113.2")] });
    expect(await push("user_a", "tok_aaaaaaaaaaaaaaaaaaaa")).toEqual({ pushed: 2, missed: 0 });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://203.0.113.1:443/api/internal/api-tokens/revoked");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${buildPlatformVerificationToken("alice", "p".repeat(32))}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({ tokenIds: ["tok_aaaaaaaaaaaaaaaaaaaa"] });
  });

  it("retries any non-2xx response before counting a delivery", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const push = createRevocationPush({ platformSecret: "p".repeat(32), fetchImpl: fetch, sleep: async () => undefined,
      computersOf: async () => [computer("alice", "203.0.113.1")] });
    expect(await push("user_a", "tok_aaaaaaaaaaaaaaaaaaaa")).toEqual({ pushed: 1, missed: 0 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("retries a failing computer 3 times, then reports it missed without blocking the others", async () => {
    const fetch = vi.fn(async (url: URL) => String(url).startsWith("https://203.0.113.1:") ? Promise.reject(new TypeError("down")) : new Response("{}"));
    const push = createRevocationPush({ platformSecret: "p".repeat(32), fetchImpl: fetch as never, sleep: async () => undefined, log: () => undefined,
      computersOf: async () => [computer("a", "203.0.113.1"), computer("b", "203.0.113.2")] });
    expect(await push("user_a", "tok_aaaaaaaaaaaaaaaaaaaa")).toEqual({ pushed: 1, missed: 1 });
    expect(fetch.mock.calls.filter(([url]) => String(url).startsWith("https://203.0.113.1:"))).toHaveLength(4);
  });
});
