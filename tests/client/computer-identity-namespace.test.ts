import { describe, expect, it, vi } from "vitest";
import { createMatrixClient } from "../../packages/client/src/index.js";

// Section 89: the hand-written client.computers namespace must not hide the generated computers.identity.* calls,
// or Studio could never read or save a computer's icon (fault: client.computers.identity is undefined).
describe("client.computers.identity", () => {
  it("reaches computers.identity.list and .set on the platform transport, next to the existing computers calls", async () => {
    const platform = vi.fn(async (operation: string) => (operation === "computers.identity.list" ? { items: [] } : { computerId: "computer:primary", identity: null, revision: 0 }));
    const client = createMatrixClient({ platformUrl: "", gatewayTransport: { call: vi.fn() }, platformTransport: { call: platform }, auth: { kind: "session" } });
    expect(typeof client.computers.list).toBe("function");
    expect(await client.computers.identity.list({})).toEqual({ items: [] });
    await client.computers.identity.set({ computerId: "computer:primary", identity: null, baseRevision: 0 });
    expect(platform).toHaveBeenCalledWith("computers.identity.list", {}, undefined);
    expect(platform).toHaveBeenCalledWith("computers.identity.set", { computerId: "computer:primary", identity: null, baseRevision: 0 }, undefined);
  });

  it("reaches the named operations that carry computer names", async () => {
    const platform = vi.fn(async (operation: string) => (operation === "computers.identity.named.list" ? { items: [] } : { computerId: "computer:primary", identity: null, name: "Lab", revision: 1 }));
    const client = createMatrixClient({ platformUrl: "", gatewayTransport: { call: vi.fn() }, platformTransport: { call: platform }, auth: { kind: "session" } });
    expect(await client.computers.identity.named.list({})).toEqual({ items: [] });
    expect(await client.computers.identity.named.set({ computerId: "computer:primary", name: "Lab", baseRevision: 0 })).toMatchObject({ name: "Lab" });
    expect(platform).toHaveBeenCalledWith("computers.identity.named.set", { computerId: "computer:primary", name: "Lab", baseRevision: 0 }, undefined);
  });

  it("reaches the name theme operations", async () => {
    const platform = vi.fn(async () => ({ theme: "sky", revision: 1 }));
    const client = createMatrixClient({ platformUrl: "", gatewayTransport: { call: vi.fn() }, platformTransport: { call: platform }, auth: { kind: "session" } });
    expect(await client.computers.identity.theme.set({ theme: "sky", baseRevision: 0 })).toEqual({ theme: "sky", revision: 1 });
    expect(await client.computers.identity.theme.get({})).toEqual({ theme: "sky", revision: 1 });
    expect(platform).toHaveBeenCalledWith("computers.identity.theme.set", { theme: "sky", baseRevision: 0 }, undefined);
  });
});
