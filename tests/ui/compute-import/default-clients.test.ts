import { afterEach, describe, expect, it, vi } from "vitest";
import { bindComputeNodesClient, computeNodesClient, type ComputeNodesNamespace } from "../../../packages/ui/src/compute-onboarding/default-client.js";
import { bindSetupImportClient, setupImportClient, type SetupImportNamespace } from "../../../packages/ui/src/setup-import/default-client.js";

afterEach(() => {
  bindComputeNodesClient(null);
  bindSetupImportClient(null);
});

describe("section 87 default clients", () => {
  // Fault: a signed-in surface shows fixture computers instead of the owner's real ones.
  it("uses the host's gateway namespace once bound, and is stable while the connection is", async () => {
    const ns = { list: vi.fn(async () => ({ items: [] })), remove: vi.fn(async () => ({ removed: true })) } as unknown as ComputeNodesNamespace;
    bindComputeNodesClient(() => ns);
    const client = computeNodesClient();
    expect(computeNodesClient()).toBe(client);
    expect(await client.list()).toEqual([]);
    await expect(client.remove({ nodeId: "n1", confirmName: "pi", baseRevision: 1 })).resolves.toBeUndefined();
    expect(ns.remove).toHaveBeenCalledWith({ nodeId: "n1", confirmName: "pi", baseRevision: 1 }, undefined);
  });

  it("answers unavailable while the host has no connection, never fixture data", async () => {
    bindComputeNodesClient(() => null);
    await expect(computeNodesClient().list()).rejects.toMatchObject({ code: "unavailable" });
    bindSetupImportClient(() => null);
    await expect(setupImportClient().targets()).rejects.toMatchObject({ code: "unavailable" });
  });

  // Fault (UI review P2 6): a host that never binds a client shows fixture computers and a real-looking command.
  it("answers unavailable when no host bound a client, never fixture data", async () => {
    bindComputeNodesClient(null);
    bindSetupImportClient(null);
    await expect(computeNodesClient().installCommand({ os: "linux", footprint: "lightweight", transport: "ssh", browserSidecar: false, keepAwake: false })).rejects.toMatchObject({ code: "unavailable" });
    await expect(setupImportClient().scan({ computerId: "local" })).rejects.toMatchObject({ code: "unavailable" });
  });

  it("unwraps the setup import targets list", async () => {
    const ns = { targets: vi.fn(async () => ({ items: [{ computerId: "local", computerName: "Main computer", toolsFound: 3 }] })) } as unknown as SetupImportNamespace;
    bindSetupImportClient(() => ns);
    expect(await setupImportClient().targets()).toEqual([{ computerId: "local", computerName: "Main computer", toolsFound: 3 }]);
  });
});
