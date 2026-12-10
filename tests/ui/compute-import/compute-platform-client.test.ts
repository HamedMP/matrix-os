// Studio's Add a computer / Computers views read the platform's owner-bound enrollment and node
// (spec 2798, Figma 87.1-87.3) instead of the owner gateway's own code store, which matrix-node never
// talks to. Faults caught: Studio shows a gateway code a real node cannot pair with; a malformed or
// failed platform answer reaches the UI as data instead of a typed error.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MatrixClientError } from "@matrix-os/client";
import {
  bindComputeNodesClient, bindComputeNodesPlatform, computeNodesClient, computeNodesClientFromPlatform, ComputePlatformHttpError,
  type ComputePlatformTransport,
} from "../../../packages/ui/src/compute-onboarding/index.js";

const request = { os: "linux", footprint: "lightweight", transport: "ssh", browserSidecar: false, keepAwake: true } as const;
const issued = { command: "curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2", sha256: "c".repeat(64), userCode: "K7M4-P9Q2", expiresAt: "2026-12-09T10:15:00.000Z" };

function transport(answer: (method: string, path: string, body: unknown) => unknown) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const send: ComputePlatformTransport["send"] = vi.fn(async (method, path, body) => {
    calls.push({ method, path, body });
    return answer(method, path, body);
  });
  return { send, calls };
}

afterEach(() => {
  bindComputeNodesPlatform(null);
  bindComputeNodesClient(null);
});

describe("Studio compute client on the platform", () => {
  it("issues the install command and decides through the platform's Studio routes", async () => {
    const t = transport((_method, path) => path.endsWith("/install-command") ? issued : { status: "approved", nodeId: "node_1" });
    const client = computeNodesClientFromPlatform(t);
    await expect(client.installCommand(request)).resolves.toEqual(issued);
    await expect(client.enrollments.decide({ userCode: "K7M4-P9Q2", decision: "approve" })).resolves.toEqual({ status: "approved", nodeId: "node_1" });
    expect(t.calls).toEqual([
      { method: "POST", path: "/api/auth/compute-enrollments/studio/install-command", body: request },
      { method: "POST", path: "/api/auth/compute-enrollments/studio/decide", body: { userCode: "K7M4-P9Q2", decision: "approve" } },
    ]);
  });

  it("can still look up a code on an older platform that rejects the offer field", async () => {
    const t = transport((_method, _path, body) => {
      if ("includeNetworkOffer" in (body as object)) throw new ComputePlatformHttpError(400);
      throw new ComputePlatformHttpError(404);
    });
    const userCode = "K7M4-P9Q2";
    await expect(computeNodesClientFromPlatform(t).enrollments.lookup({ userCode, includeNetworkOffer: true }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(t.calls.map(call => call.body)).toEqual([{ userCode, includeNetworkOffer: true }, { userCode }]);
  });

  it("reads the node list and readiness, and removes with the typed name", async () => {
    const readiness = { nodeId: "node_1", checks: ["transport", "identity", "engine", "capacity", "power"].map((id) => ({ id, label: id, state: "pending", detail: null })) };
    const t = transport((method, path) => method === "DELETE" ? { status: "revoked" } : path.endsWith("/readiness") ? readiness : { items: [] });
    const client = computeNodesClientFromPlatform(t);
    await expect(client.list()).resolves.toEqual([]);
    await expect(client.readiness({ nodeId: "node_1" })).resolves.toEqual(readiness);
    await client.remove({ nodeId: "node_1", confirmName: "old-thinkpad", baseRevision: 2 });
    expect(t.calls.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /api/auth/compute-nodes/studio", "GET /api/auth/compute-nodes/studio/node_1/readiness", "DELETE /api/auth/compute-nodes/node_1",
    ]);
    expect(t.calls[2]!.body).toEqual({ confirmName: "old-thinkpad" });
  });

  it("turns platform refusals and malformed answers into typed errors", async () => {
    const statuses: Record<number, string> = { 400: "invalid_request", 401: "unauthorized", 403: "denied", 404: "not_found", 409: "conflict", 429: "busy", 503: "unavailable" };
    for (const [status, code] of Object.entries(statuses)) {
      const client = computeNodesClientFromPlatform(transport(() => { throw new ComputePlatformHttpError(Number(status)); }));
      await expect(client.enrollments.lookup({ userCode: "K7M4-P9Q2" }), status).rejects.toMatchObject({ code });
    }
    const malformed = computeNodesClientFromPlatform(transport(() => ({ userCode: "K7M4-P9Q2" })));
    const error = await malformed.installCommand(request).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(MatrixClientError);
    expect((error as MatrixClientError).code).toBe("unavailable");
  });

  it("has no platform route for renames yet, and says so", async () => {
    const t = transport(() => ({}));
    await expect(computeNodesClientFromPlatform(t).update({ nodeId: "node_1", displayName: "build", baseRevision: 1 })).rejects.toMatchObject({ code: "unavailable" });
    expect(t.calls).toEqual([]);
  });

  it("prefers the host's platform binding over the gateway namespace", async () => {
    const t = transport(() => issued);
    const gateway = { installCommand: vi.fn() };
    bindComputeNodesClient(() => gateway as never);
    bindComputeNodesPlatform(() => t);
    await computeNodesClient().installCommand(request);
    expect(gateway.installCommand).not.toHaveBeenCalled();
    expect(t.calls).toHaveLength(1);
    bindComputeNodesPlatform(() => null);
    await expect(computeNodesClient().installCommand(request)).rejects.toMatchObject({ code: "unavailable" });
  });
});
