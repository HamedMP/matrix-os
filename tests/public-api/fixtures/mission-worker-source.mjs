import assert from "node:assert/strict";
import { buildForwardedProxyHeaders } from "../../../packages/platform/src/session-routing-proxy.ts";
import { sanitizeProxyResponseHeaders } from "../../../packages/platform/src/proxy-headers.ts";
import { randomBytes } from "node:crypto";
import { attachMissionWorkerAdmission, readMissionWorkerAdmission } from "../../../packages/platform/src/public-api/mission-worker-admission.ts";
import { bindMissionWorkerReader } from "../../../packages/gateway/src/public-api/mission-worker-reader.ts";
import { MISSION_WORKER_SOURCE_HEADER, MISSION_WORKER_BROKER_PATH } from "@matrix-os/contracts/mission-worker-grant";

for (const name of [MISSION_WORKER_SOURCE_HEADER, "x-matrix-mission-worker-grant"]) {
  assert.equal(buildForwardedProxyHeaders({ [name]: "fixture" }).has(name), false);
  assert.equal(sanitizeProxyResponseHeaders(new Headers({ [name]: "fixture" })).has(name), false);
}
const secret = randomBytes(32).toString("base64url");
const machine = { clerkUserId: "owner", runtimeSlot: "primary", machineId: "main" };
const identity = { source: "auth", userId: machine.clerkUserId };
const query = { operation: "agents.goals.get", goalId: "goal-a", runtimeSlot: "preview" };
const clock = Math.floor(Date.now()/1000);
async function admission(input, claims, who = identity) {
  const headers = new Headers();
  await attachMissionWorkerAdmission(headers, "POST", "/api/v1/" + query.operation, new Blob([JSON.stringify(input)]),
    who, machine, secret, claims, clock);
  return headers.get(MISSION_WORKER_SOURCE_HEADER);
}
const ticket = await admission({ goalId: query.goalId });
assert.ok(ticket);
const valid = await readMissionWorkerAdmission(ticket, secret, query, clock);
assert.equal(valid.sub, identity.userId);
assert.equal(valid.machineId, machine.machineId);
assert.equal(valid.slot, machine.runtimeSlot);
assert.equal(valid.caller.kind, "owner");
assert.equal(await readMissionWorkerAdmission(ticket, secret, { ...query, goalId: "goal-b" }, clock), null);
assert.equal(await readMissionWorkerAdmission(ticket, secret, query, clock + 21), null);
assert.equal(await admission({}, undefined), null);
assert.equal(await admission({ goalId: query.goalId }, undefined, { ...identity, source: "static-route" }), null);
const claims = { sub: identity.userId, tid: "tok_" + "a".repeat(20), tname: "fixture", exp: clock + 11,
  scp: ["agents.read", "computers.read"], cmp: ["primary"] };
const restricted = await admission({ goalId: query.goalId }, claims);
assert.ok(restricted);
assert.equal(await readMissionWorkerAdmission(restricted, secret, query, clock), null);
assert.equal((await readMissionWorkerAdmission(restricted, secret, { ...query, runtimeSlot: "primary" }, clock)).caller.tokenId, claims.tid);
assert.equal(await admission({ goalId: query.goalId }, { ...claims, scp: ["computers.read"] }), null);
const inbound = new Request("https://source.example/api/v1/" + query.operation, {
  headers: { [MISSION_WORKER_SOURCE_HEADER]: ticket, cookie: "fixture-cookie", authorization: "Bearer ignored-fixture" },
});
const env = { PLATFORM_INTERNAL_URL: "https://platform.example", MATRIX_AUTH_TOKEN: "machine-fixture" };
let calls = 0;
const read = bindMissionWorkerReader(env, inbound, { kind: "owner", principal: { userId: "owner", source: "platform-verified" } },
  query.operation, { goalId: query.goalId }, async (url, init) => {
    calls++;
    assert.equal(String(url), env.PLATFORM_INTERNAL_URL + MISSION_WORKER_BROKER_PATH);
    assert.deepEqual([...new Headers(init.headers).keys()].sort(), ["authorization","content-type",MISSION_WORKER_SOURCE_HEADER].sort());
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer machine-fixture");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(init.body), { ownerId: "owner", sourceSlot: "primary", tokenId: null, query });
    return Response.json({ status: "ok", operation: query.operation, goalId: query.goalId, children: [], count: 0 });
  });
const signal = new AbortController().signal;
assert.equal((await read(query, signal)).status, "ok");
assert.equal((await read({ ...query, goalId: "goal-b" }, signal)).status, "denied");
assert.equal(calls, 1);
console.log("Passed source admission, goal and slot binding, scope, expiry and machine-only broker dispatch");
