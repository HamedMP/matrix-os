import { z } from "zod/v4";
import { Hono } from "hono";
import { sql } from "kysely";
import { AgentApprovalSchema } from "@matrix-os/contracts/agents-orchestration";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { createMissionHumanRoutes } from "../../../packages/gateway/src/agents/mission/human-routes.js";
import { missionServicesFactory } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createAgentsApprovalRoutes } from "../../../packages/gateway/src/agents/routes/approvals.js";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context.js";
import { createAgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { createAgentsTestDb, OWNER, withVerifiedApprovalHooks } from "./support.js";

const CALLER = { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" };
const TAB = { workspaceId: "project-rules", tabId: "tab-rules", incarnation: `ti_${"a".repeat(32)}` };
const NODE = `primary:${TAB.workspaceId}:${TAB.tabId}:${TAB.incarnation}`;

describe("Mission rule creation and its prompt decision", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let agents: Awaited<ReturnType<typeof createAgentOrchestrationServices>>;
  let app: Hono;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    agents = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "primary", watchdogAutostart: false });
    const mission = missionServicesFactory({ db: fixture.db, agents: async () => agents });
    await mission();
    await fixture.db.insertInto("agent_nodes").values({
      id: NODE, owner_id: OWNER, computer_id: "primary", workspace_id: TAB.workspaceId, tab_id: TAB.tabId, incarnation: TAB.incarnation,
      parent_node_id: null, space_id: null, name: "Rule fixture", labels: "[]", harness: "claude", template: null, placement: "tab", focus: false,
      pin_side: false, lifetime: "outlive", keep: false, state: "live", exit_code: null, created_by: "agent", depth: 0, display_name: null,
      pinned: false, archived_at: null, deleted_at: null, revision: 1, last_progress_at: new Date(), created_at: new Date(), finished_at: null,
    }).execute();
    const context = createAgentsRouteContext({
      enabled: true, services: async () => agents, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
      resolveCaller: async (caller) => caller.paneId === CALLER.paneId ? TAB : undefined, isHuman: () => true,
    });
    app = new Hono();
    app.use("/api/agents/approvals/*", withVerifiedApprovalHooks);
    app.route("/api/agents", createAgentsApprovalRoutes(context));
    app.route("/api/agents", createMissionHumanRoutes({ context, services: mission, missionEnabled: async () => true }));
  });

  afterEach(async () => {
    await agents.close();
    await fixture.close();
  });

  function post(path: string, body: unknown) {
    return app.request(`/api/agents/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }

  async function register() {
    const response = await post("approvals", {
      caller: CALLER, harness: "claude", requestId: "rule-prompt", sessionGeneration: "gen-1", actionSummary: "Bash: pnpm lint",
      actionDigest: "a".repeat(64), holdMs: 120_000,
    });
    expect(response.status).toBe(200);
    return z.object({ approval: AgentApprovalSchema }).parse(await response.json()).approval;
  }

  function rulesDb() {
    return fixture.db.withTables<Pick<MissionDatabase, "mission_rules" | "mission_rule_events">>();
  }

  it("leaves no rule or audit entry when deciding the first prompt rolls back, then commits both on retry", async () => {
    const approval = await register();
    await sql`ALTER TABLE agent_events ADD CONSTRAINT fixture_decision_write CHECK (type <> 'approval.decided')`.execute(fixture.db);
    const input = { approvalId: approval.id, scope: "agent" };
    const failed = await post("mission/rules/create", input);
    expect(failed.status).toBe(503);
    expect(await agents.approvals.get(OWNER, approval.id)).toMatchObject({ state: "pending", decision: null });
    expect(await rulesDb().selectFrom("mission_rules").select("id").execute()).toEqual([]);
    expect(await rulesDb().selectFrom("mission_rule_events").select("kind").execute()).toEqual([]);
    expect((await agents.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(1);

    await sql`ALTER TABLE agent_events DROP CONSTRAINT fixture_decision_write`.execute(fixture.db);
    expect((await post("mission/rules/create", input)).status).toBe(200);
    expect((await post("mission/rules/create", input)).status).toBe(409);
    expect(await agents.approvals.get(OWNER, approval.id)).toMatchObject({ state: "decided", decision: "allow_once", revision: 2 });
    expect(await rulesDb().selectFrom("mission_rules").select("command_kind").execute()).toEqual([{ command_kind: "lint_format" }]);
    expect(await rulesDb().selectFrom("mission_rule_events").select("kind").execute()).toEqual([{ kind: "created" }]);
    expect((await agents.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toEqual([]);
  });

  it("keeps the original approval pending when writing the rule audit fails", async () => {
    const approval = await register();
    await sql`ALTER TABLE mission_rule_events ADD CONSTRAINT fixture_rule_audit CHECK (kind <> 'created')`.execute(fixture.db);
    expect((await post("mission/rules/create", { approvalId: approval.id, scope: "agent" })).status).toBe(503);
    expect(await agents.approvals.get(OWNER, approval.id)).toMatchObject({ state: "pending", decision: null, revision: 1 });
    expect(await rulesDb().selectFrom("mission_rules").select("id").execute()).toEqual([]);
    expect((await agents.inbox.list(OWNER, { filter: "all", limit: 10 })).items).toHaveLength(1);
  });
});
