import { describe, expect, it, vi } from "vitest";
import { HeadscaleController } from "../../../packages/platform/src/compute-nodes/headscale-controller.js";

const now = Date.parse("2026-12-09T12:00:00Z");
const expiration = new Date(now + 120_000).toISOString();
const policy = { acls: [{ action: "accept", src: ["autogroup:member"], dst: ["autogroup:self:*"] }] };
const key = { user: { id: "17" }, id: "31", key: "synthetic-once-only", expiration };

function controller(...bodies: (object | Response)[]) {
  const request = vi.fn(async (_url: string, _init: RequestInit) => {
    const body = bodies.shift();
    if (!body) throw new Error("unexpected request");
    return body instanceof Response ? body : Response.json(body);
  });
  return { api: new HeadscaleController("https://control.example", "synthetic-admin", request, () => now), request };
}

describe("Headscale admin boundary", () => {
  it("allows replacement only for the exact expired, unused key", async () => {
    const expired = new Date(now - 60_000).toISOString();
    const listed = (overrides: object) => ({ preAuthKeys: [{ ...key, expiration: expired, used: false, ...overrides }] });
    for (const [result, reply] of [[true, listed({})], [false, listed({ used: true })],
      [false, listed({ user: { id: "19" } })], [false, listed({ expiration })], [false, { preAuthKeys: [] }]] as const) {
      expect(await controller(reply).api.expiredUnused("17", "31")).toBe(result);
    }
  });

  it("verifies isolation before creating a short-lived single-use untagged key in the bound namespace", async () => {
    const { api, request } = controller({ policy: JSON.stringify(policy) }, { preAuthKey: key });
    expect(await api.issue("17", expiration)).toEqual({ keyId: "31", authKey: key.key, expiresAt: expiration });
    expect(request).toHaveBeenNthCalledWith(2, "https://control.example/api/v1/preauthkey", expect.objectContaining({
      method: "POST", redirect: "error", body: JSON.stringify({ user: "17", reusable: false, ephemeral: false, expiration, aclTags: [] }),
    }));
  });
  it.each([{}, { acls: [] }, { ...policy, grants: [{ src: ["*"], dst: ["*"] }] }])("refuses issuance with a missing or unexpected effective policy", async (other) => {
    const { api, request } = controller({ policy: JSON.stringify(other) });
    await expect(api.issue("17", expiration)).rejects.toThrow("unavailable");
    expect(request).toHaveBeenCalledTimes(1);
  });
  it.each([{ ...key, reusable: true }, { ...key, user: { id: "18" } }, { ...key, expiration: "2099-01-01T00:00:00Z" }])("withholds credentials when the provider changes their scope", async invalid => {
    const { api } = controller({ policy: JSON.stringify(policy) }, { preAuthKey: invalid });
    await expect(api.issue("17", expiration)).rejects.toThrow(/^Managed network unavailable$/);
  });
  it("suppresses upstream errors that echo credentials", async () => {
    const { api } = controller(Response.json({ message: key.key }, { status: 500 }));
    await expect(api.issue("17", expiration)).rejects.toThrow(/^Managed network unavailable$/);
  });
  it("expires the grant before deleting only the joined node with both matching provider IDs", async () => {
    const nodes = [
      { id: "100", user: { id: "17" }, preAuthKey: { id: "31" } },
      { id: "101", user: { id: "18" }, preAuthKey: { id: "31" } },
      { id: "102", user: { id: "17" }, preAuthKey: { id: "32" } },
    ];
    const { api, request } = controller({}, { nodes }, {});
    await api.revoke({ id: "17", name: "matrix-example" }, "31");
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://control.example/api/v1/preauthkey/expire", "https://control.example/api/v1/node?user=matrix-example", "https://control.example/api/v1/node/100",
    ]);
  });
});
