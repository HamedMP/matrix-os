// Spec 2797 → Integration wiring → Flag. Faults caught: the blackboard turning
// on without the installed capability, a slow or failing platform holding a
// request or opening the gate, the flag read on every request, and a redirect
// or oversized answer being trusted.
import { describe, expect, it, vi } from "vitest";
import { createBlackboardGate } from "../../../packages/gateway/src/blackboard/flag.js";

const PLATFORM = { PLATFORM_INTERNAL_URL: "https://platform.internal", UPGRADE_TOKEN: "t".repeat(64), MATRIX_HANDLE: "alice" };

function answer(body: unknown, init: ResponseInit = { status: 200 }) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { ...init, headers: { "content-type": "application/json" } });
}

describe("blackboard gate", () => {
  it("stays off without the installed capability, and never asks the platform", async () => {
    const fetcher = vi.fn();
    const gate = createBlackboardGate({ env: { ...PLATFORM }, fetch: fetcher });
    expect(await gate.isEnabled()).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("is on for preview runtimes, which the platform marks and customers never get, without asking the platform", async () => {
    const fetcher = vi.fn();
    const gate = createBlackboardGate({ env: { ...PLATFORM, MATRIX_PREVIEW_RUNTIME: "true" }, fetch: fetcher });
    expect(await gate.isEnabled()).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await createBlackboardGate({ env: { ...PLATFORM, MATRIX_PREVIEW_RUNTIME: "yes" }, fetch: fetcher }).isEnabled()).toBe(false);
  });

  it("follows the capability alone where there is no platform (self-hosted, local)", async () => {
    expect(await createBlackboardGate({ env: { MATRIX_BLACKBOARD: "1" }, fetch: vi.fn() }).isEnabled()).toBe(true);
  });

  it("asks the platform for this machine's flag with the machine token, no redirects, and a timeout", async () => {
    const fetcher = vi.fn(async () => answer({ enabled: true }));
    const gate = createBlackboardGate({ env: { ...PLATFORM, MATRIX_BLACKBOARD: "1" }, fetch: fetcher });
    expect(await gate.isEnabled()).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://platform.internal/internal/containers/alice/flags/blackboard-shell");
    expect(init.headers).toEqual({ authorization: `Bearer ${"t".repeat(64)}` });
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("caches the answer for five minutes", async () => {
    const now = { value: 0 };
    const fetcher = vi.fn(async () => answer({ enabled: true }));
    const gate = createBlackboardGate({ env: { ...PLATFORM, MATRIX_BLACKBOARD: "1" }, fetch: fetcher, now: () => now.value });
    await gate.isEnabled();
    now.value = 299_000;
    await gate.isEnabled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    now.value = 301_000;
    await gate.isEnabled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a non-200 answer", async () => answer({ enabled: true }, { status: 503 })],
    ["a malformed answer", async () => answer("{nope")],
    ["an answer of the wrong shape", async () => answer({ enabled: "yes" })],
    ["an oversized answer", async () => answer({ enabled: true, pad: "x".repeat(4096) })],
    ["a network failure", async () => { throw new TypeError("fetch failed"); }],
    ["a timeout", async () => { throw new DOMException("timed out", "TimeoutError"); }],
  ])("fails closed on %s", async (_label, respond) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const gate = createBlackboardGate({ env: { ...PLATFORM, MATRIX_BLACKBOARD: "1" }, fetch: vi.fn(respond) });
    expect(await gate.isEnabled()).toBe(false);
    warn.mockRestore();
  });

  it("retries a failed read after 30 seconds, not on every request", async () => {
    const now = { value: 0 };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetcher = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const gate = createBlackboardGate({ env: { ...PLATFORM, MATRIX_BLACKBOARD: "1" }, fetch: fetcher, now: () => now.value });
    await gate.isEnabled();
    await gate.isEnabled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    now.value = 31_000;
    await gate.isEnabled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
