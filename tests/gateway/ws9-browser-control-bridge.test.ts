import { describe, expect, it, vi } from "vitest";
import { createSharedBrowserBroker } from "../../packages/gateway/src/shared-browser/broker.js";

/**
 * V2b: Take control / Hand back on a run card (section 84's store) must switch the shared Chrome broker too.
 * Otherwise the owner thinks they have the page while the agent keeps acting on it.
 */
function setup() {
  const driver = { execute: vi.fn(async () => ({ success: true, observationId: "obs-1", content: "ok" })), invalidateObservation: vi.fn(), detach: vi.fn(async () => {}) };
  const ledger = { computerName: "Main computer", start: vi.fn(async () => "brun_1"), awaitBrowsing: vi.fn(async () => "browsing" as const),
    gate: vi.fn(async () => ({ kind: "allow" as const })), awaitDecision: vi.fn(async () => ({ kind: "pending" as const })), step: vi.fn(async () => {}), finish: vi.fn(async () => {}) };
  const setHumanControl = vi.fn(async () => {});
  const broker = createSharedBrowserBroker({ ownerId: "owner", driver: driver as never, setHumanControl, runTtlMs: 60_000, drainTimeoutMs: 100, runLedger: ledger });
  const binding = { ownerId: "owner", chatId: "c", runId: "r", harness: "pi" as const };
  const controller = new AbortController();
  const grant = broker.openRun(binding, controller.signal);
  return { broker, binding, controller, grant };
}

describe("run card Take control / Hand back reach the broker", () => {
  const owner = { identity: "matrix-owner", binding: "owner" };
  const principal = { userId: "default", source: "session" } as never;

  async function ops(brokerControl: (runId: string, action: "takeover" | "resume") => Promise<boolean>) {
    const { Kysely } = await import("kysely");
    const { KyselyPGlite } = await import("kysely-pglite");
    const { registerBrowserRunOperations } = await import("../../packages/gateway/src/browser-runs/operations.js");
    const { clearOperationHandlers, createOperationHandlerLookup } = await import("../../packages/gateway/src/public-api/operation-handlers.js");
    clearOperationHandlers();
    const kysely = new Kysely<any>({ dialect: (await KyselyPGlite.create()).dialect });
    const registration = registerBrowserRunOperations({ kysely: () => kysely, brokerControl });
    const lookup = createOperationHandlerLookup({ isEnabled: async (flag) => flag === "browser_agent_runs" });
    const store = (await registration.store())!;
    await store.upsertComputer({ computerId: "computer:primary", computerName: "Main computer", windowCap: 2 });
    await store.setAccess({ computerId: "computer:primary", state: "allowed", mode: "risky", baseRevision: 0 });
    const run = await (await registration.lifecycle())!.startRun({ computerId: "computer:primary", computerName: "Main computer",
      actor: { kind: "chat_agent", chatId: "c1", turnId: "t1", harness: "codex" }, actorLabel: "codex", title: "Compare", interactive: true });
    const call = (name: "browser.runs.takeControl" | "browser.runs.handBack", baseRevision: number) =>
      lookup(name)!(principal, { runId: run.runId, baseRevision }, owner) as Promise<{ ok: boolean; result?: { state: string; revision: number } }>;
    return { run, store, call, close: async () => { clearOperationHandlers(); await registration.close(); await kysely.destroy(); } };
  }

  it("stops the agent in the broker before the store says the owner has control, and resumes it on hand back", async () => {
    const order: string[] = [];
    const brokerControl = vi.fn(async (_id: string, action: string) => { order.push(`broker:${action}`); return true; });
    const o = await ops(brokerControl);
    const taken = await o.call("browser.runs.takeControl", o.run.revision);
    order.push("store:owner_control");
    expect(taken).toMatchObject({ ok: true, result: { state: "owner_control" } });
    const back = await o.call("browser.runs.handBack", taken.result!.revision);
    expect(back).toMatchObject({ ok: true, result: { state: "browsing" } });
    expect(order).toEqual(["broker:takeover", "store:owner_control", "broker:resume"]);
    expect(brokerControl).toHaveBeenCalledWith(o.run.runId, "takeover");
    await o.close();
  }, 30_000);

  it("gives the agent the page back when the store refuses Take control", async () => {
    const brokerControl = vi.fn(async () => true);
    const o = await ops(brokerControl);
    expect(await o.call("browser.runs.takeControl", o.run.revision + 7)).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(brokerControl.mock.calls.map(([, action]) => action)).toEqual(["takeover", "resume"]);
    await o.close();
  }, 30_000);

  it("changes nothing when the broker can't take over", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const o = await ops(vi.fn(async () => { throw new Error("chrome gone"); }));
    expect(await o.call("browser.runs.takeControl", o.run.revision)).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect((await o.store.get(o.run.runId)).state).toBe("browsing");
    await o.close();
    warn.mockRestore();
  }, 30_000);
});

describe("broker control for a ledger run", () => {
  it("takes over and resumes only the run that is active here", async () => {
    const s = setup();
    expect(await s.broker.controlLedgerRun("brun_1", "takeover")).toBe(false); // not started on this broker yet
    await s.broker.execute(s.binding, { action: "snapshot" }, s.controller.signal);
    expect(await s.broker.controlLedgerRun("brun_other", "takeover")).toBe(false);
    expect(await s.broker.controlLedgerRun("brun_1", "takeover")).toBe(true);
    expect(s.broker.status().phase).toBe("human");
    // The agent can't act while the owner has the page.
    await expect(s.broker.execute(s.binding, { action: "snapshot" }, s.controller.signal)).rejects.toThrow();
    expect(await s.broker.controlLedgerRun("brun_1", "resume")).toBe(true);
    expect(s.broker.status().phase).toBe("agent");
    await s.grant.close();
    await s.broker.close();
  });
});
