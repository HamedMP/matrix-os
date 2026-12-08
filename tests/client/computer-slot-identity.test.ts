import { expect, it, vi } from "vitest";
import { createMatrixClient, type ClientTransport } from "@matrix-os/client";

it("keeps a build request off primary and retries when the inventory returns the requested slot", async () => {
  let slot = "primary";
  const platform: ClientTransport = { call: vi.fn(async () => ({
    handle: "alice", runtimeSlot: slot, label: "Main Computer", kind: "customer",
    availability: "available", capabilities: [],
    gatewayPath: slot === "primary" ? "/vm/alice" : "/vm/alice?runtime=build",
  })) };
  const fetch = vi.fn(async () => Response.json({ ok: true, result: { workspaces: [] } }));
  const client = createMatrixClient({
    platformUrl: "https://app.example", auth: { kind: "session" }, platformTransport: platform, fetch,
  });
  try {
    const build = client.computer("build");
    const requests = await Promise.allSettled([build.terminal.tabs.list(), build.terminal.tabs.list()]);
    expect(fetch).not.toHaveBeenCalled();
    for (const result of requests) {
      expect(result).toMatchObject({ status: "rejected", reason: { code: "unavailable" } });
    }
    expect(platform.call).toHaveBeenCalledTimes(1);
    slot = "build";
    await expect(build.terminal.tabs.list()).resolves.toEqual({ workspaces: [] });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "https://app.example/vm/alice/api/v1/terminal.tabs.list?runtime=build", expect.anything(),
    );
  } finally {
    client.dispose();
  }
});
