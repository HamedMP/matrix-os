// Local test mode employee pool (spec 2730 "Local test mode"): capped, and retired employees' runners close so replacements can start.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createInMemoryFactoryRelay } from "../../../packages/gateway/src/factory/relay/in-memory.js";
import type { FactoryRunner } from "../../../packages/gateway/src/factory/runner/runner.js";
import type { FactoryRepository } from "../../../packages/gateway/src/factory/store/repository.js";
import { createLocalEmployeePool } from "../../../packages/gateway/src/server/factory-runner-services.js";

const runnerStub = (over: Partial<FactoryRunner> = {}): FactoryRunner => ({ handlers: () => ({}), localRoutes: () => new Hono(), reconcileOnStart: async () => ({ reattached: 0, failed: 0 }),
  sweepWorktrees: async () => 0, idle: async () => undefined, close: async () => undefined, ...over });
const poolWith = (store: unknown, buildRunner: NonNullable<Parameters<typeof createLocalEmployeePool>[0]["buildRunner"]>) => createLocalEmployeePool({
  memory: createInMemoryFactoryRelay(), homePath: "/nonexistent", terminal: {} as never, usage: null, localMode: true, log: () => undefined, store: store as FactoryRepository,
  tokens: { get: async () => { throw new Error("unused"); }, clear: () => undefined }, buildRunner });

describe("local employee pool", () => {
  // Fault: retired employees kept their runners, so after 16 local hires every replacement got dispatch_unreachable.
  it("closes retired employees' runners to make room at the cap, and keeps active ones", async () => {
    const retired = new Set<string>(), closed: string[] = [];
    const pool = poolWith({ findEmployeeBySlot: async (slot: string) => (retired.has(slot) ? undefined : { runtime_slot: slot }) },
      (slot) => runnerStub({ close: async () => { closed.push(slot); } }));
    const deliver = async (slot: string) => (await pool.coordinatorRelay("primary").send(slot, { type: "bogus" } as never)).status;
    for (let i = 0; i < 16; i += 1) expect(await deliver(`local-${i}`)).not.toBe(503);
    expect(await deliver("local-new")).toBe(503);
    retired.add("local-0").add("local-5");
    expect(await deliver("local-new")).not.toBe(503);
    expect(closed.sort()).toEqual(["local-0", "local-5"]);
    await pool.close();
  });

  // Fault: after a restart every stage was restored into the first runner, so answers to its own slot got run_not_active.
  it("restores each unfinished stage into its own employee's runner", async () => {
    const emps = [{ id: "e_a", runtime_slot: "local-a", local: true }, { id: "e_b", runtime_slot: "local-b", local: true }], stages: Record<string, string> = { s_b: "e_b", s_a: "e_a", s_gone: "e_x" };
    const restored: Record<string, string[]> = {};
    await poolWith({ listEmployees: async () => emps, getEmployee: async (id: string) => emps.find((e) => e.id === id), getStageRun: async (id: string) => ({ employee_id: stages[id] }),
      inboxUnfinished: async () => Object.keys(stages).map((stage_run_id) => ({ stage_run_id })) }, (slot, _relay, own) => runnerStub({
      reconcileOnStart: async () => { restored[slot] = (await own.inboxUnfinished()).map((row) => row.stage_run_id); return { reattached: 0, failed: 0 }; } })).start();
    expect(restored).toEqual({ "local-a": ["s_a", "s_gone"], "local-b": ["s_b"] }); // an unowned stage still gets one reconcile
  });

  // Fault: runners share one inbox and worktree folder, so one runner's sweep force-deleted a checkout another runner was still using.
  it("keeps worktrees of runs active on any local runner out of every runner's sweep", async () => {
    const row = (runId: string) => ({ stage_run_id: runId, message: { message: { runId, repo: "acme/demo" } } }), swept: Record<string, string[]> = {};
    await poolWith({ listEmployees: async () => [{ runtime_slot: "local-a", local: true }, { runtime_slot: "local-b", local: true }], getStageRun: async () => undefined,
      inboxUnfinished: async () => [row("run_live")], inboxEndedBefore: async () => [row("run_live"), row("run_old")] }, (slot, _relay, own) => runnerStub({
      reconcileOnStart: async () => { swept[slot] = (await own.inboxEndedBefore(new Date())).map((r) => r.stage_run_id); return { reattached: 0, failed: 0 }; } })).start();
    expect(swept).toEqual({ "local-a": ["run_old"], "local-b": ["run_old"] });
  });
});
