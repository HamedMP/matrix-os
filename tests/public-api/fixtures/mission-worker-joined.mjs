import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { sql } from "kysely";
import { MISSION_WORKER_BROKER_PATH, MISSION_WORKER_TARGET_PATH } from "@matrix-os/contracts/mission-worker-grant";
import { createTestPlatformDb, destroyTestPlatformDb } from "../../platform/platform-db-test-helper.ts";
import { createAgentsTestDb, OWNER } from "../../gateway/agents/support.ts";
import { insertUserMachine } from "../../../packages/platform/src/db.ts";
import { buildRuntimeAuthToken } from "../../../packages/platform/src/platform-token.ts";
import { buildRuntimeUserProof } from "../../../packages/platform/src/runtime-auth.ts";
import { issueApiAccessJwt } from "../../../packages/platform/src/api-tokens/exchange.ts";
import { verifyPlatformApiAccessJwt } from "../../../packages/platform/src/api-tokens/access-keys.ts";
import { createApiTokenRepository } from "../../../packages/platform/src/api-tokens/repository.ts";
import { createPlatformPublicApiRoutes } from "../../../packages/platform/src/public-api/routes.ts";
import { createPlatformFeatureGate } from "../../../packages/platform/src/public-api/feature-gate.ts";
import { attachMissionWorkerAdmission } from "../../../packages/platform/src/public-api/mission-worker-admission.ts";
import { attachPlacementTicket } from "../../../packages/platform/src/public-api/placement-ticket.ts";
import { authMiddleware } from "../../../packages/gateway/src/auth.ts";
import { createMissionWorkerTargetRoutes } from "../../../packages/gateway/src/public-api/mission-worker-target.ts";
import { registerPublicApi } from "../../../packages/gateway/src/public-api/register.ts";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.ts";
import { bootstrapMissionDatabase } from "../../../packages/gateway/src/agents/mission/database.ts";
import { createBoardService } from "../../../packages/gateway/src/agents/mission/board-service.ts";
import { localFleetSource, registerMissionOperations } from "../../../packages/gateway/src/agents/mission/operations.ts";
import { createGoalWorkerTarget } from "../../../packages/gateway/src/agents/mission/goal-workers.ts";

const parent = await createTestPlatformDb({ freshSchema: true });
const main = await createAgentsTestDb();
const preview = await createAgentsTestDb();
const secret = randomBytes(32).toString("base64url");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keys = { algorithm: "RS256", signingKey: privateKey, verificationKey: publicKey };
const env = { MATRIX_FLAGS: "all", NODE_ENV: "test", MATRIX_USER_ID: OWNER, MATRIX_HANDLE: "shared",
  MATRIX_RUNTIME_SLOT: "primary", PLATFORM_INTERNAL_URL: "https://platform.example" };
const machines = new Map();
const targets = new Map();
let targetCalls = [];
let lastBroker;
const slots = ["primary","preview"];
try {
  for (const [i,slot] of slots.entries()) {
    const db = slot === "primary" ? main.db : preview.db;
    await bootstrapAgentsDatabase(db);
    const machine = { machineId: "machine-" + slot, runtimeSlot: slot, clerkUserId: OWNER, handle: "shared",
      status: "running", provisioningClass: i ? "preview" : "customer", publicIPv4: "192.0.2." + (10+i), substrate: "vps",
      hetznerServerId: 300+i, imageVersion: "fixture", serverType: "fixture", provisionedAt: new Date().toISOString() };
    await insertUserMachine(parent.db, machine);
    machines.set(slot, machine);
    const app = new Hono();
    app.use("*", authMiddleware(buildRuntimeAuthToken(machine, secret)));
    app.route(MISSION_WORKER_TARGET_PATH, createMissionWorkerTargetRoutes({
      local: () => ({ ownerId: OWNER, runtimeSlot: slot, machineId: machine.machineId }), verificationKey: async () => publicKey,
      isTokenRevoked: () => false, isEnabled: async () => true,
      read: createGoalWorkerTarget(db, { ownerId: OWNER, runtimeSlot: slot, computerId: "shared" }),
    }));
    targets.set(machine.publicIPv4, app);
  }
  const platform = createPlatformPublicApiRoutes({
    db: parent.db, platformSecret: secret, apiAccessKeys: keys, platformJwtSecret: "", legacyContainerRoutingEnabled: false,
    gate: createPlatformFeatureGate({ env }), logRouteError: (_route, error) => { throw error; },
    workerChannel: { fetchImpl: async (url, init) => {
      const target = new URL(url);
      assert.equal(target.pathname, MISSION_WORKER_TARGET_PATH);
      targetCalls.push(JSON.parse(init.body));
      return targets.get(target.hostname).request(target.pathname, init);
    } },
  });
  const primary = machines.get("primary");
  env.MATRIX_AUTH_TOKEN = buildRuntimeAuthToken(primary, secret);
  const api = new Hono();
  api.use("*", authMiddleware(env.MATRIX_AUTH_TOKEN, { readApiPublicKey: async () => publicKey.export({ type: "spki", format: "pem" }) }));
  registerPublicApi(api, { terminal: null, terminalOwnerIds: [OWNER], ownerDb: () => main.db, env,
    fetch: async (url, init) => {
      if (new URL(url).pathname === MISSION_WORKER_BROKER_PATH) lastBroker = { url: String(url), init };
      return platform.request(new Request(url, init));
    } });
  await bootstrapMissionDatabase(main.db);
  const board = createBoardService({ db: main.db, fleet: localFleetSource("shared") });
  registerMissionOperations({ ownerIds: [OWNER], env, services: async () => ({ ownerId: OWNER, board }) });
  const inventory = slots.map(runtimeSlot => ({ runtimeSlot, label: runtimeSlot, availability: "available" }));
  const goal = await board.createGoal(OWNER, { clientRequestId: randomUUID(), title: "Two computers", computerIds: slots,
    agentMix: [{ harness: "claude", count: 1 }], needsYouRouting: "inbox", stopAt: { budgetMinor: null, maxHours: 1 } }, inventory);
  const row = await main.db.selectFrom("mission_goals").selectAll().where("id","=",goal.id).executeTakeFirstOrThrow();
  await sql`INSERT INTO mission_goals (owner_id,id,program_id,program_name,title,computer_id,create_plan,updated_at)
    SELECT ${OWNER}, 'later-' || i, ${row.program_id}, 'My goals', 'Later', 'primary', ${JSON.stringify(row.create_plan)}::jsonb,
    now() + interval '1 minute' FROM generate_series(1,100) i`.execute(main.db);
  for (const { db } of [main, preview]) {
    await sql`INSERT INTO agent_nodes (id,owner_id,computer_id,workspace_id,tab_id,incarnation,name,labels,harness,
      placement,focus,pin_side,lifetime,keep,state,created_by,depth,revision,last_progress_at,created_at)
      VALUES ('node',${OWNER},'shared','workspace','tab','1','Worker',jsonb_build_object('goal',${goal.id}::text),'claude',
      'tab',false,false,'outlive',true,'live','user',0,1,now(),now())`.execute(db);
  }
  async function post(name, input, access) {
    const path = "/api/v1/" + name;
    const body = JSON.stringify(input);
    const headers = new Headers({ "content-type": "application/json" });
    const identity = { handle: "shared", userId: OWNER, source: "auth" };
    if (access) headers.set("authorization", "Bearer " + access);
    else {
      headers.set("authorization","Bearer " + env.MATRIX_AUTH_TOKEN);
      headers.set("x-platform-user-id", OWNER);
      headers.set("x-platform-verified", buildRuntimeUserProof(primary, OWNER, secret));
      attachPlacementTicket(headers,"POST",path,identity,primary,secret);
    }
    await attachMissionWorkerAdmission(headers,"POST",path,new Blob([body]),identity,primary,secret,
      access ? await verifyPlatformApiAccessJwt(access, keys) : undefined);
    const res = await api.request(path,{ method: "POST", headers, body });
    const answer = await res.json();
    assert.equal(res.status,200,JSON.stringify(answer));
    return answer.result;
  }
  const list = await post("agents.goals.list",{ limit: 1 });
  assert.equal(list.program.agentCount,2);
  assert.notEqual(list.goals[0].id,goal.id);
  assert.deepEqual(targetCalls.map(call => call.goalIds.length).sort((a,b) => a-b),[1,1,100,100]);
  const detail = await post("agents.goals.get",{ goalId: goal.id, includeWorkerSlots: true });
  assert.deepEqual(detail.children.map(child => child.runtimeSlot).sort(),slots.slice().sort());
  const repo = createApiTokenRepository(parent.db);
  const { token } = await repo.create(OWNER,{ name: "Primary only", bundle: "read_only", computers: ["primary"], expiresInDays: 1 },"test");
  const access = await issueApiAccessJwt({ keys, owner: OWNER, token });
  targetCalls = [];
  const restricted = await post("agents.goals.get",{ goalId: goal.id, includeWorkerSlots: true },access.accessToken);
  assert.equal(restricted.goal.agentCount,1);
  assert.deepEqual(targetCalls.map(q => q.runtimeSlot),["primary"]);
  const retry = (query, patch) => platform.request(lastBroker.url,{ ...lastBroker.init,
    body: JSON.stringify({ ...JSON.parse(lastBroker.init.body), query, ...patch }) });
  const q = { operation: "agents.goals.get", goalId: goal.id, runtimeSlot: "primary" };
  assert.equal((await retry({ ...q, runtimeSlot: "preview" })).status,403);
  assert.equal((await retry({ ...q, goalId: "another-goal" })).status,403);
  assert.equal((await retry(q, { tokenId: null })).status,403);
  await repo.revoke(OWNER,token.id,"test");
  assert.equal((await retry(q)).status,403);
  await post("agents.goals.get",{ goalId: goal.id });
  const other = { ...q, runtimeSlot: "preview" };
  await parent.db.executor.updateTable("user_machines").set({ status:"stopped" }).where("machine_id","=","machine-preview").execute();
  assert.equal((await retry(other)).status,503);
  await parent.db.executor.deleteFrom("user_machines").where("machine_id","=","machine-preview").execute();
  assert.equal((await retry(other)).status,403);
  console.log("Passed source public API route through platform to two authenticated gateways, 101 planned goals, restricted token, changed selector, token revocation, offline and removed placements");
} finally {
  await main.close(); await preview.close(); await destroyTestPlatformDb(parent.db);
}
