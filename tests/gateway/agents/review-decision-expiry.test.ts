import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsTestDb, OWNER } from "./support.js";

// Fault detected (G3 review note, #4194): a decision gate nobody reads stayed "open" past its
// deadline until the hourly maintenance sweep, so its Activity card offered dead options.
describe("decision gates expire on time without a reader", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let clock: number;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    clock = Date.parse("2026-12-08T06:00:00Z");
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false });
  });
  afterEach(async () => {
    await services.close();
    await fixture.close();
  });

  it("is expired by the 5 s sweep, not the hourly one", async () => {
    const gate = await services.decisions.ask(OWNER, { question: "Ship now?", options: ["Yes", "No"], timeoutMinutes: 1, clientRequestId: "expiry-sweep-1" }, { kind: "owner" });
    clock += 2 * 60_000;
    await new Promise((resolve) => setTimeout(resolve, 6_500));
    const row = await fixture.db.selectFrom("agent_decisions").select("state").where("id", "=", gate.id).executeTakeFirstOrThrow();
    expect(row.state).toBe("expired");
  }, 20_000);
});
