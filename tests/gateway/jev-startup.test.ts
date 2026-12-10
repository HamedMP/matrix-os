// Structural (t14m 16:5x): server.ts passed the 2000-line limit, so the Jev startup block moved to server/jev-startup.ts
// with no behaviour change. This pins the wiring the block had: the runtime's inputs, the inbox runtime only with an
// owner, late-bound dependencies read when called (provider settings, Hermes source and Chat agents are assigned
// after this block in server.ts), and an init failure leaving Jev off. Faults: a getter read too early (startup
// crash or a stale null), the inbox built without an owner, an init failure taking the gateway down.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../packages/gateway/src/jev/runtime.js", () => ({ initializeJevRuntime: vi.fn() }));
vi.mock("../../packages/gateway/src/jev/inbox-production.js", () => ({ createProductionJevInboxRuntime: vi.fn(() => ({ routes: "inbox-routes" })) }));
vi.mock("../../packages/gateway/src/funded-ai-route-readiness-client.js", () => ({ createFundedAiRouteReadinessClient: vi.fn(() => "routes-client") }));

import { initializeJevRuntime } from "../../packages/gateway/src/jev/runtime.js";
import { createProductionJevInboxRuntime } from "../../packages/gateway/src/jev/inbox-production.js";
import { startGatewayJev } from "../../packages/gateway/src/server/jev-startup.js";

afterEach(() => vi.clearAllMocks());

const base = {
  homePath: "/home/matrix/home", db: null, databaseUrl: "postgres://x", credentialProvider: null,
  summary: null, internalBaseUrl: "http://platform", machineToken: "t", platformDb: null, pipedream: null,
};

describe("startGatewayJev", () => {
  it("builds the runtime and the owner's inbox, reading late-bound dependencies only when called", async () => {
    vi.mocked(initializeJevRuntime).mockResolvedValue({ service: "svc", batchStore: "batches" } as never);
    let settings: { getSnapshot: () => Promise<string> } | undefined;
    const hermes = Object.assign(vi.fn(async () => "hermes-runtime"), { invalidate: vi.fn() });
    let agents: { get: (scope: unknown, id: string) => Promise<unknown> } | null = null;
    const result = await startGatewayJev({
      ...base, ownerId: "  owner-1 ", fundedAiRuntimeConfig: { identity: { ownerId: "funded-1" } } as never,
      providerSettings: () => settings as never, hermes: () => hermes as never, agents: () => agents as never,
    });
    expect(initializeJevRuntime).toHaveBeenCalledWith({ db: null, databaseUrl: undefined, credentialProvider: null, fundedRuntimeEnabled: true });
    expect(result).toMatchObject({ jevService: "svc", jevInboxRuntime: { routes: "inbox-routes" } });
    const options = vi.mocked(createProductionJevInboxRuntime).mock.calls[0]![0];
    expect(options).toMatchObject({ homePath: "/home/matrix/home", ownerId: "owner-1", fundedOwnerId: "funded-1", service: "svc",
      batchStore: "batches", routes: "routes-client", internalBaseUrl: "http://platform", machineToken: "t" });
    // Assigned later in server.ts: missing at startup, read when the inbox calls.
    expect(() => options.settings.getSnapshot()).toThrow("Provider settings are unavailable");
    settings = { getSnapshot: async () => "snapshot" };
    await expect(options.settings.getSnapshot()).resolves.toBe("snapshot");
    const signal = new AbortController().signal;
    await expect(options.runtimeSource!(signal)).resolves.toBe("hermes-runtime");
    expect(hermes).toHaveBeenCalledWith(signal);
    options.runtimeSource!.invalidate?.();
    expect(hermes.invalidate).toHaveBeenCalled();
    await expect(options.getAgent("owner-1", "a1")).resolves.toBeNull();
    agents = { get: vi.fn(async () => "agent") };
    await expect(options.getAgent("owner-1", "a1")).resolves.toBe("agent");
    expect(agents.get).toHaveBeenCalledWith({ type: "personal", ownerId: "owner-1" }, "a1");
  });

  it("has no inbox without an owner, and an init failure leaves Jev off without throwing", async () => {
    vi.mocked(initializeJevRuntime).mockRejectedValue(new TypeError("db down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const result = await startGatewayJev({ ...base, ownerId: "  ", fundedAiRuntimeConfig: null,
        providerSettings: () => undefined, hermes: () => undefined as never, agents: () => null });
      expect(result).toEqual({ jevService: null, jevRuntime: null, jevInboxRuntime: null });
      expect(createProductionJevInboxRuntime).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith("[jev] Failed to initialize:", "TypeError");
    } finally { error.mockRestore(); }
  });
});
