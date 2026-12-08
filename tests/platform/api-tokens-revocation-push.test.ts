import { describe, expect, it, vi } from "vitest";
import { createRevocationPush } from "../../packages/platform/src/api-tokens/revocation-push.js";
import { buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";

describe("revocation push", () => {
  it("tells every computer with its own machine token and a timeout", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
    const push = createRevocationPush({ platformSecret: "p".repeat(32), fetch: fetch as never, sleep: async () => undefined,
      computersOf: async () => [{ handle: "alice", gatewayUrl: "https://alice.internal" }, { handle: "alice-build", gatewayUrl: "https://b.internal" }] });
    expect(await push("user_a", "tok_aaaaaaaaaaaaaaaaaaaa")).toEqual({ pushed: 2, missed: 0 });
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("https://alice.internal/api/internal/api-tokens/revoked");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${buildPlatformVerificationToken("alice", "p".repeat(32))}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({ tokenIds: ["tok_aaaaaaaaaaaaaaaaaaaa"] });
  });

  it("retries a failing computer 3 times, then reports it missed without blocking the others", async () => {
    const fetch = vi.fn(async (url: URL) => String(url).startsWith("https://down") ? Promise.reject(new TypeError("down")) : new Response("{}"));
    const push = createRevocationPush({ platformSecret: "p".repeat(32), fetch: fetch as never, sleep: async () => undefined, log: () => undefined,
      computersOf: async () => [{ handle: "a", gatewayUrl: "https://down.internal" }, { handle: "b", gatewayUrl: "https://up.internal" }] });
    expect(await push("user_a", "tok_aaaaaaaaaaaaaaaaaaaa")).toEqual({ pushed: 1, missed: 1 });
    expect(fetch.mock.calls.filter(([url]) => String(url).startsWith("https://down"))).toHaveLength(4);
  });
});
