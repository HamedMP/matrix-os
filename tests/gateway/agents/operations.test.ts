import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { registerAgentOperations } from "../../../packages/gateway/src/agents/operations.js";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createAgentsTestDb, OWNER, terminalItem } from "./support.js";

const ASK = { question: "Ship now or after the freeze?", options: ["Now", "After the freeze"], clientRequestId: "ops-decision-1" };

// Fault detected: SDK/CLI/MCP callers reach WS-4 without the flag or owner gate, an app or
// token answers an approval or decision, or WS-4 errors leak as non-App-OS codes.
describe("agents.* App OS operations", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let enabled = true;
  const lookup = () => createOperationHandlerLookup({ isEnabled: async (flag) => enabled && flag === "studio_v2_agents" });
  const call = (operation: string, input: unknown, principal = { userId: OWNER, source: "jwt" as const }) =>
    lookup()(operation as never)!(principal as never, input);
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    enabled = true;
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
    clearOperationHandlers();
    registerAgentOperations({ services: async () => services, ownerIds: [OWNER], env: { NODE_ENV: "production" } });
  });
  afterEach(async () => {
    clearOperationHandlers();
    await services.close();
    await fixture.close();
  });

  it("serves the owner, refuses everyone else, and is unavailable with the flag off", async () => {
    await services.inbox.upsert(OWNER, terminalItem("w1:t1"));
    expect(await call("agents.inbox.counts", {})).toMatchObject({ ok: true, result: { needsYou: 1 } });
    expect(await call("agents.inbox.counts", {}, { userId: "someone_else", source: "jwt" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    enabled = false;
    expect(await call("agents.inbox.counts", {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("decisions: an API token may ask but never choose; a person chooses; errors are App OS codes", async () => {
    const asked = await call("agents.decisions.ask", ASK, { userId: OWNER, source: "api-token" as never });
    expect(asked).toMatchObject({ ok: true });
    const id = (asked as { result: { decision: { id: string } } }).result.decision.id;
    const choice = { optionIndex: 1, revision: 1, clientRequestId: "ops-choose-1" };
    expect(await call("agents.decisions.choose", { decisionId: id, choice }, { userId: OWNER, source: "api-token" as never })).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await call("agents.decisions.choose", { decisionId: id, choice })).toMatchObject({ ok: true, result: { decision: { state: "chosen", choice: 1 } } });
    expect(await call("agents.decisions.choose", { decisionId: id, choice: { ...choice, revision: 2, clientRequestId: "ops-choose-2" } })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await call("agents.decisions.get", { decisionId: "00000000-0000-4000-8000-000000000999" })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
