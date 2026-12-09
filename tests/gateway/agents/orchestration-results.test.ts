import { mkdtemp, mkdir, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services.js";
import { missionServicesFactory } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createAgentsTestDb, OWNER } from "./support.js";

let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
let home: string;
let agents: AgentOrchestrationServices;
const open = () => missionServicesFactory({ db: fixture.db, homePath: home, agents: async () => agents })();
const input = { goal: "g1", nodeId: "n1", state: "done" as const, result: "All six regression cases passed.", clientRequestId: randomUUID() };
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "mission-report-"));
  fixture = await createAgentsTestDb();
  agents = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", watchdogAutostart: false });
  await open();
  await sql`INSERT INTO mission_goals(id,owner_id,program_id,program_name,title,computer_id) VALUES('g1',${OWNER},'p','program','verify','main')`.execute(fixture.db);
  await sql`INSERT INTO agent_nodes(id,owner_id,computer_id,workspace_id,tab_id,incarnation,name,labels,placement,focus,pin_side,
    lifetime,keep,state,created_by,depth,revision,last_progress_at,created_at)
    VALUES('n1',${OWNER},'main','w','t','gen','verifier','{"goal":"g1"}','tab',false,false,'outlive',true,'live','agent',1,1,now(),now())`.execute(fixture.db);
});
afterEach(async () => {
  await agents.close();
  await fixture.close();
  await rm(home, { recursive: true, force: true });
});

it("replays one immutable result, links it on the agent page and refuses edited retries", async () => {
  const mission = (await open())!;
  const receipt = await mission.reports!.record(OWNER, input);
  expect(receipt.path).toMatch(/^agents\/results\/g1\/verifier-\d+\.md$/);
  expect(await readFile(join(home, receipt.path), "utf8")).toContain(input.result);
  expect(await (await open())!.reports!.record(OWNER, input)).toEqual(receipt);
  expect(await readdir(join(home, "agents/results/g1"))).toHaveLength(1);
  expect((await mission.pages.page(OWNER, "n1")).blocks).toContainEqual(expect.objectContaining({ kind: "result", body: receipt.path }));
  await expect(mission.reports!.record(OWNER, { ...input, result: "Edited" })).rejects.toMatchObject({ code: "conflict" });
});

it("rejects a symlinked destination before publishing a page block or writing through it", async () => {
  const elsewhere = await mkdtemp(join(tmpdir(), "report-escape-"));
  try {
    await mkdir(join(home, "agents"));
    await symlink(elsewhere, join(home, "agents/results"));
    const mission = (await open())!;
    await expect(mission.reports!.record(OWNER, input)).rejects.toThrow();
    expect(await readdir(elsewhere)).toEqual([]);
    expect((await mission.pages.page(OWNER, "n1")).blocks).toEqual([]);
  } finally { await rm(elsewhere, { recursive: true, force: true }); }
});
