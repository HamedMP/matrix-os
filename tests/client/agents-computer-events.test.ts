import { afterEach, expect, it, vi } from "vitest";
import type { Computer } from "@matrix-os/client";
import { createAgentsClient } from "../../packages/ui/src/agents/agents-client.js";
import { webAgentsSocketFor } from "../../shell/src/lib/matrix-client.js";
import { desktopAgentsSocketFor } from "../../desktop/src/renderer/src/lib/matrix-client.js";

const origin = "https://app.matrix-os.com";
const secondary: Computer = {
  handle: "alice", runtimeSlot: "build", kind: "customer", availability: "available",
  label: "Additional Computer", gatewayPath: "/vm/alice?runtime=build", capabilities: [],
};
const path = "/ws/agents/stream";
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("fetches each Web socket credential on B and resumes B while the document remains on A", async () => {
  vi.stubGlobal("window", { location: new URL(origin + "/vm/alice") });
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "");
  const tokens = vi.fn(async () => Response.json({ token: "fixture-token", expiresAt: Date.now() + 60_000 }));
  vi.stubGlobal("fetch", tokens);
  const scope = new AbortController();
  const socketUrl = webAgentsSocketFor(secondary, scope.signal);
  for (const cursor of [0, 37]) {
    const target = new URL(await socketUrl(path + "?after=" + cursor));
    expect(target.origin + target.pathname).toBe("wss://app.matrix-os.com/vm/alice/~runtime/build" + path);
    expect(Object.fromEntries(target.searchParams)).toEqual({ after: String(cursor), token: "fixture-token" });
    expect(tokens).toHaveBeenLastCalledWith(origin + "/vm/alice/~runtime/build/api/auth/ws-token",
      expect.objectContaining({ credentials: "same-origin", signal: expect.any(AbortSignal) }));
  }
  expect(tokens).toHaveBeenCalledTimes(2);
  scope.abort();
  await expect(socketUrl(path)).rejects.toThrow();
  expect(tokens).toHaveBeenCalledTimes(2);
});

it("retains the Electron platform origin and B on open and resume, with credentials supplied by main", async () => {
  const scope = new AbortController();
  const socketUrl = desktopAgentsSocketFor(origin, secondary, scope.signal);
  expect(await socketUrl(path)).toBe("wss://app.matrix-os.com/vm/alice/~runtime/build" + path);
  expect(await socketUrl(path + "?after=37")).toBe("wss://app.matrix-os.com/vm/alice/~runtime/build" + path + "?after=37");
  await expect(socketUrl(path + "?after=37&runtime=primary")).rejects.toThrow();
  scope.abort();
  await expect(socketUrl(path)).rejects.toThrow();
});

it("discards a late Web credential when the owner changes during a reconnect", async () => {
  vi.stubGlobal("window", { location: new URL(origin) });
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "");
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  const scope = new AbortController();
  const reconnect = webAgentsSocketFor(secondary, scope.signal)(path + "?after=37");
  scope.abort();
  finish(Response.json({ token: "expired-owner-fixture", expiresAt: Date.now() + 60_000 }));
  await expect(reconnect).rejects.toThrow();
});


it.each(["web", "electron"] as const)("opens and resumes the %s slot socket with the countdown capability", async (host) => {
  vi.stubGlobal("window", { location: new URL(origin + "/vm/alice") });
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "");
  const tokens = vi.fn(async () => Response.json({ token: "fixture-token", expiresAt: Date.now() + 60_000 }));
  vi.stubGlobal("fetch", tokens);
  const scope = new AbortController();
  const socketUrl = host === "web" ? webAgentsSocketFor(secondary, scope.signal)
    : desktopAgentsSocketFor(origin, secondary, scope.signal);
  const createSocket = vi.fn((_url: string) => ({
    readyState: 1, send: vi.fn(), close: vi.fn(), addEventListener: vi.fn(),
  }));
  const client = createAgentsClient({ request: vi.fn(), socketUrl, createSocket });
  for (const [index, cursor] of [null, 37].entries()) {
    const onClose = vi.fn();
    const connection = client.stream.open({ cursor, includeNextRepingAt: true, includeLastReplyAt: true, onFrame: vi.fn(), onClose });
    try {
      await vi.waitFor(() => expect(createSocket).toHaveBeenCalledTimes(index + 1));
      const target = new URL(createSocket.mock.calls[index]![0]);
      expect(target.origin + target.pathname).toBe("wss://app.matrix-os.com/vm/alice/~runtime/build" + path);
      expect(target.searchParams.get("includeNextRepingAt")).toBe("1");
      expect(target.searchParams.get("includeLastReplyAt")).toBe("1");
      expect(target.searchParams.get("after")).toBe(cursor === null ? null : "37");
      expect(target.searchParams.get("token")).toBe(host === "web" ? "fixture-token" : null);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      connection.close();
    }
  }
  expect(tokens).toHaveBeenCalledTimes(host === "web" ? 2 : 0);
});
