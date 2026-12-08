import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SystemCapacitySchema, isComputerFull, memoryUsageLabel } from "@matrix-os/contracts/lifecycle";
import { createCapacityRoutes } from "../../../packages/gateway/src/system/capacity-routes.js";

// Spec 2792 LC-24, Figma L13.4. User outcome: the computer-full dialog says
// how much memory is in use against the limit. Faults caught: host memory
// reported as the limit inside a cgroup, guessed session counts, non-owners.
let cgroup: string;
beforeEach(async () => { cgroup = await mkdtemp(join(tmpdir(), "ws15-cgroup-")); });
afterEach(async () => { await rm(cgroup, { recursive: true, force: true }); });

function app(options: Partial<Parameters<typeof createCapacityRoutes>[0]> = {}, owner = "user_owner") {
  const root = new Hono();
  root.route("/", createCapacityRoutes({ runtimeOwnerId: "user_owner", getOwnerId: () => owner, cgroupRoot: cgroup, env: { MATRIX_FLAGS: "all" }, ...options }));
  return root;
}

describe("GET /api/system/capacity", () => {
  it("reads the cgroup limit and leaves sessions unknown without WS-4", async () => {
    await writeFile(join(cgroup, "memory.current"), String(31.2 * 1024 * 1024 * 1024));
    await writeFile(join(cgroup, "memory.max"), String(32 * 1024 * 1024 * 1024));
    const body = SystemCapacitySchema.parse(await (await app().request("/api/system/capacity")).json());
    expect(body).toMatchObject({ source: "cgroup", memoryTotalMiB: 32 * 1024, sessions: null, idleSessions: null });
    expect(isComputerFull(body)).toBe(true);
    expect(memoryUsageLabel(body)).toBe("31.2 of 32 GB");
  });

  it("falls back to host memory when the cgroup has no limit", async () => {
    await writeFile(join(cgroup, "memory.current"), "1000");
    await writeFile(join(cgroup, "memory.max"), "max");
    expect(SystemCapacitySchema.parse(await (await app().request("/api/system/capacity")).json()).source).toBe("host");
  });

  it("reads the flag through WS-2's feature gate when provided (D25), and fails closed when it throws", async () => {
    await writeFile(join(cgroup, "memory.current"), "1000");
    await writeFile(join(cgroup, "memory.max"), "max");
    expect((await app({ env: { MATRIX_FLAGS: "all" }, flagOn: async () => false }).request("/api/system/capacity")).status).toBe(503);
    expect((await app({ env: {}, flagOn: async (flag) => flag === "studio_v2_lifecycle" }).request("/api/system/capacity")).status).toBe(200);
    expect((await app({ env: { MATRIX_FLAGS: "all" }, flagOn: async () => { throw new Error("gate down"); } }).request("/api/system/capacity")).status).toBe(503);
  });

  it("includes WS-4 sessions when provided, and is owner only", async () => {
    const res = await app({ sessions: () => ({ read: async () => ({ sessions: 7, idleSessions: [{ ref: "t1", label: "dev server", idleSince: "2026-12-08T02:00:00.000Z" }] }) }) }).request("/api/system/capacity");
    expect(await res.json()).toMatchObject({ sessions: 7, idleSessions: [{ label: "dev server" }] });
    expect((await app({}, "user_other").request("/api/system/capacity")).status).toBe(403);
  });
});
