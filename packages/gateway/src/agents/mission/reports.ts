import { isDeepStrictEqual } from "node:util";
import { sql, type Kysely, type Transaction } from "kysely";
import { MissionReportSchema, type MissionReport } from "@matrix-os/contracts/agents-mission";
import { AgentsError } from "../errors.js";
import { appendAgentEvent } from "../events.js";
import type { AgentOrchestrationServices } from "../services.js";
import type { MissionDatabase } from "./database.js";
import { publishResultFile } from "./result-file.js";

export async function migrateReports(trx: Transaction<MissionDatabase>) {
  await sql`CREATE TABLE mission_agent_reports (
    owner_id text NOT NULL, request_id uuid NOT NULL, seq bigint GENERATED ALWAYS AS IDENTITY, agent_slug text NOT NULL,
    report jsonb NOT NULL, published boolean NOT NULL DEFAULT false, PRIMARY KEY(owner_id,request_id), UNIQUE(seq)
  )`.execute(trx);
}

export function createReports(db: Kysely<MissionDatabase>, agents: AgentOrchestrationServices, home?: string) {
  return {
    async record(owner: string, input: MissionReport) {
      if (!home) throw new AgentsError("unavailable");
      const report = MissionReportSchema.parse(input);
      const row = await db.transaction().execute(async trx => {
        const node = await trx.selectFrom("agent_nodes").select(["name", "labels"]).where("owner_id", "=", owner)
          .where("id", "=", report.nodeId).where("deleted_at", "is", null).executeTakeFirst();
        const goal = await trx.selectFrom("mission_goals").select("id").where("owner_id", "=", owner)
          .where("id", "=", report.goal).where("archived_at", "is", null).executeTakeFirst();
        if (!goal || !node || (node.labels as Record<string, unknown>)?.goal !== report.goal) throw new AgentsError("not_found");
        const slug = node.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 64) || "agent";
        await trx.insertInto("mission_agent_reports").values({ owner_id: owner, request_id: report.clientRequestId, agent_slug: slug, report: JSON.stringify(report) })
          .onConflict(c => c.columns(["owner_id", "request_id"]).doNothing()).execute();
        const row = await trx.selectFrom("mission_agent_reports").selectAll().where("owner_id", "=", owner).where("request_id", "=", report.clientRequestId).executeTakeFirstOrThrow();
        if (!isDeepStrictEqual(row.report, report)) throw new AgentsError("conflict");
        return row;
      });
      const seq = Number(row.seq);
      const filename = `${row.agent_slug}-${seq}.md`;
      const path = `agents/results/${report.goal}/${filename}`;
      const front = { state: report.state, goal: report.goal, layer: report.layer ?? null, sha: report.sha ?? null,
        branch: report.branch ?? null, pr: report.pr ?? null, tests: report.tests ?? null, review: report.review ?? null,
        blockers: report.blockers ?? [], next: report.next ?? null };
      const markdown = "---\n" + Object.entries(front).map(([key,v]) => key + ": " + JSON.stringify(v)).join("\n") + "\n---\n\n" + report.result + "\n";
      await publishResultFile(home, report.goal, filename, markdown);
      await db.transaction().execute(async trx => {
        const fresh = await trx.updateTable("mission_agent_reports").set({ published: true }).where("owner_id", "=", owner)
          .where("request_id", "=", report.clientRequestId).where("published", "=", false).returning("seq").executeTakeFirst();
        if (!fresh) return;
        const title = report.state === "blocked" ? "Worker reported a blocker" : "Worker reported completion";
        const id = "b-" + report.clientRequestId;
        await trx.insertInto("agent_blocks").values({ id, owner_id: owner, lineage_id: report.nodeId, parent_block_id: null,
          kind: "result", position: String(Date.now()).padStart(16, "0") + "-" + seq, revision: 1, archived_at: null, created_at: new Date(),
          content: JSON.stringify({ resultKind: "file", title, body: path, pr: null, testRun: null }) }).execute();
        await agents.inbox.upsertIn(trx, owner, {
          source: "agent_report", sourceRef: report.clientRequestId, title, preview: path.slice(0, 180), kind: report.state === "blocked" ? "stalled" : "done",
          target: { kind: "node", nodeId: report.nodeId }, actions: [{ type: "open", label: "Read report" }],
        });
        await appendAgentEvent(trx, { ownerId: owner, type: "result.published", subjectKind: "node", subjectId: report.nodeId,
          revision: 1, payload: { path, goal: report.goal, state: report.state, seq } });
      });
      agents.stream.notify(owner);
      return { path, seq, state: report.state };
    },
  };
}
