import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { MISSION_WORKER_HEADER, MISSION_WORKER_TARGET_PATH } from "@matrix-os/contracts/mission-worker-grant";
import { buildRuntimeAuthToken } from "../../../packages/platform/src/platform-token.js";
import { issueMissionWorkerGrant } from "../../../packages/platform/src/public-api/mission-worker-grant.js";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { clearOperationHandlers } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { markApiTokenRevoked } from "../../../packages/gateway/src/public-api/token-auth.js";
import { startAgentsStudio } from "../../../packages/gateway/src/server/agents-routes.js";
import { OWNER, createAgentsTestDb } from "./support.js";

it("reads this target's workers through runtime auth and the mounted grant verifier", async () => {
  const fixture = await createAgentsTestDb();
  const machine = { handle: "fixture", machineId: "fixture-machine", runtimeSlot: "preview", substrate: "owned" };
  const bearer = buildRuntimeAuthToken(machine, randomBytes(32).toString("hex"));
  const app = new Hono();
  app.use("*", authMiddleware(bearer));
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keys = { algorithm: "RS256" as const, signingKey: privateKey, verificationKey: publicKey };
  const tokenId = randomUUID();
  const query = { runtimeSlot: machine.runtimeSlot, operation: "agents.goals.list" as const, goalIds: ["goal", "empty"] };
  const admitted = { ownerId: OWNER, caller: { kind: "token" as const, tokenId }, scope: "agents.read" as const,
    operation: query.operation, sourceSlot: "primary", targetSlot: machine.runtimeSlot, targetMachineId: machine.machineId };
  const grant = async (targetMachineId = machine.machineId) => (await issueMissionWorkerGrant(keys,
    { ...admitted, targetMachineId, expiresAt: Math.floor(Date.now() / 1000) + 60 }, query))!;
  const post = (signed: string, withBearer = true) => app.request(MISSION_WORKER_TARGET_PATH, { method: "POST",
    headers: { "content-type": "application/json", [MISSION_WORKER_HEADER]: signed, ...(withBearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(query) });
  const env = { MATRIX_RUNTIME_SLOT: machine.runtimeSlot, MATRIX_MACHINE_ID: machine.machineId, MATRIX_HANDLE: machine.handle };
  let blockedFlag = "";
  let publishedKey: string | null = publicKey.export({ type: "spki", format: "pem" }).toString();
  let handle: Awaited<ReturnType<typeof startAgentsStudio>> | undefined;
  try {
    await bootstrapAgentsDatabase(fixture.db);
    await sql`INSERT INTO agent_nodes (id,owner_id,computer_id,workspace_id,tab_id,incarnation,name,labels,
      placement,focus,pin_side,lifetime,keep,state,created_by,depth,revision,last_progress_at,created_at)
      SELECT id, owner_id, 'fixture','ws',id,'1','fixture','{"goal":"goal"}'::jsonb,
      'tab',false,false,'outlive',true,'live','user',0,1,now(),now() FROM (VALUES
      ('own', ${OWNER}::text), ('other', 'different-owner')) AS fixture(id, owner_id)`.execute(fixture.db);
    handle = await startAgentsStudio({
      app, upgradeWebSocket: () => () => new Response(null), kysely: fixture.db, ownerId: OWNER, ownerIds: [OWNER],
      env, readApiPublicKey: async () => publishedKey, homePath: "",
      terminalAgents: { agents: { observeWaits: () => () => undefined }, verbs: {}, setOrchestration: () => undefined },
      ports: { get: (port: { id: string }) => port.id === "public-api.featureGate" ? { isEnabled: async (flag: string) => flag !== blockedFlag } : null,
        provide: () => undefined },
    } as never);
    expect((await post(await grant(), false)).status).toBe(401);
    expect((await post("")).status).toBe(403);
    const success = await post(await grant());
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({ status: "ok", operation: query.operation, counts: [{ goalId: "goal", count: 1 }, { goalId: "empty", count: 0 }] });
    expect((await post(await grant("another-machine"))).status).toBe(403);
    for (blockedFlag of ["studio_v2_agents", "agents_mission_control", "studio_v2_api"]) {
      expect((await post(await grant())).status).toBe(503);
    }
    blockedFlag = "";
    markApiTokenRevoked(tokenId);
    expect((await post(await grant())).status).toBe(403);
    publishedKey = null;
    expect((await post(await grant())).status).toBe(503);
  } finally {
    await handle?.close?.();
    clearOperationHandlers();
    await fixture.close();
  }
});
