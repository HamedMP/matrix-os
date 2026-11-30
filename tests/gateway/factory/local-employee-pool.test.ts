// Local test mode employee pool (spec 2730 "Local test mode"): capped, and retired employees' runners close so replacements can start.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createInMemoryFactoryRelay } from "../../../packages/gateway/src/factory/relay/in-memory.js";
import type { FactoryRunner } from "../../../packages/gateway/src/factory/runner/runner.js";
import type { FactoryRepository } from "../../../packages/gateway/src/factory/store/repository.js";
import { createLocalEmployeePool } from "../../../packages/gateway/src/server/factory-runner-services.js";

describe("local employee pool", () => {
  // Fault: retired employees kept their runners, so after 16 local hires every replacement got dispatch_unreachable.
  it("closes retired employees' runners to make room at the cap, and keeps active ones", async () => {
    const retired = new Set<string>();
    const closed: string[] = [];
    const pool = createLocalEmployeePool({
      memory: createInMemoryFactoryRelay(), homePath: "/nonexistent", terminal: {} as never, usage: null, localMode: true, log: () => undefined,
      store: { findEmployeeBySlot: async (slot: string) => (retired.has(slot) ? undefined : { runtime_slot: slot }) } as unknown as FactoryRepository,
      tokens: { get: async () => { throw new Error("unused"); }, clear: () => undefined },
      buildRunner: (slot) => ({ handlers: () => ({}), localRoutes: () => new Hono(), reconcileOnStart: async () => ({ reattached: 0, failed: 0 }),
        sweepWorktrees: async () => 0, idle: async () => undefined, close: async () => { closed.push(slot); } }) satisfies FactoryRunner,
    });
    const deliver = async (slot: string) => (await pool.coordinatorRelay("primary").send(slot, { type: "bogus" } as never)).status;
    for (let i = 0; i < 16; i += 1) expect(await deliver(`local-${i}`)).not.toBe(503);
    expect(await deliver("local-new")).toBe(503);
    retired.add("local-0").add("local-5");
    expect(await deliver("local-new")).not.toBe(503);
    expect(closed.sort()).toEqual(["local-0", "local-5"]);
    await pool.close();
  });
});
