import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { issueMissionWorkerGrant } from "../../../packages/platform/src/public-api/mission-worker-grant.ts";
import { createMissionWorkerTargetRoutes } from "../../../packages/gateway/src/public-api/mission-worker-target.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keys = { algorithm: "RS256", signingKey: privateKey, verificationKey: publicKey };
const user = "fixture_owner";
const query = { operation: "agents.goals.list", runtimeSlot: "preview", goalIds: ["a", "b"] };
let now = 1710000000;
const admitted = { ownerId: user, caller: { kind: "owner" }, scope: "agents.read", operation: query.operation,
  sourceSlot: "primary", targetSlot: "preview", targetMachineId: "machine-b", expiresAt: now + 90 };
const grant = await issueMissionWorkerGrant(keys, admitted, query, now);
assert.equal(typeof grant, "string");
let enabled = true;
let reads = 0;
let revoked = false;
let localOwner = user;
let key = publicKey;
let machineId = "machine-b";
const routes = createMissionWorkerTargetRoutes({
  local: () => ({ ownerId: localOwner, runtimeSlot: "preview", machineId }),
  verificationKey: async () => key,
  isEnabled: async () => enabled,
  now: () => now,
  isTokenRevoked: id => id === "fixture-token" && revoked,
  read: async (owner, selector, signal) => {
    reads++;
    assert.equal(owner, user);
    assert.deepEqual(selector, { ...query, goalIds: ["b", "a"] });
    assert.ok(signal instanceof AbortSignal);
    return { status: "ok", operation: query.operation, counts: [{ goalId: "a", count: 1 }, { goalId: "b", count: 0 }] };
  },
});
const post = (body, token = grant) => routes.request("/", { method: "POST",
  headers: { "content-type": "application/json", "x-matrix-mission-worker-grant": token }, body: JSON.stringify(body) });
const ok = await post({ ...query, goalIds: ["b", "a"] });
assert.equal(ok.status, 200);
assert.deepEqual((await ok.json()).counts, [{ goalId: "a", count: 1 }, { goalId: "b", count: 0 }]);
for (const other of [{ ...query, goalIds: ["b"] }, { ...query, runtimeSlot: "primary" },
  { operation: "agents.goals.get", goalId: "a", runtimeSlot: "preview" }]) assert.equal((await post(other)).status, 403);
assert.equal((await post(query, "")).status, 403);
const tokenGrant = await issueMissionWorkerGrant(keys, { ...admitted, caller: { kind: "token", tokenId: "fixture-token" } }, query, now);
revoked = true;
assert.equal((await post(query, tokenGrant)).status, 403);
localOwner = "another-fixture-owner";
assert.equal((await post(query)).status, 403);
localOwner = user;
machineId = "machine-a";
assert.equal((await post(query)).status, 403);
machineId = "machine-b";
key = null;
assert.equal((await post(query)).status, 503);
key = publicKey;
enabled = false;
assert.equal((await post(query)).status, 503);
enabled = true;
now += 21;
assert.equal((await post(query)).status, 403);
assert.equal(reads, 1);
assert.equal(await issueMissionWorkerGrant(keys, { ...admitted, targetSlot: "other" }, query, now), null);
assert.equal(await issueMissionWorkerGrant(keys, { ...admitted, expiresAt: now }, query, now), null);
const controller = new AbortController();
const started = Promise.withResolvers();
const pending = Promise.withResolvers();
const slow = createMissionWorkerTargetRoutes({
  now: () => now,
  local: () => ({ ownerId: user, runtimeSlot: "preview", machineId }),
  verificationKey: async () => publicKey, isEnabled: async () => true, isTokenRevoked: () => false,
  read: async () => { started.resolve(); return pending.promise; },
});
const fresh = await issueMissionWorkerGrant(keys, admitted, query, now);
const slowResponse = slow.request("/", { method: "POST", headers: { "content-type": "application/json",
  "x-matrix-mission-worker-grant": fresh }, body: JSON.stringify(query), signal: controller.signal });
await started.promise;
controller.abort();
let timer;
try {
  assert.equal((await Promise.race([slowResponse, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("worker query held an aborted HTTP request")), 150);
  })])).status, 503);
} finally {
  clearTimeout(timer);
  pending.resolve({ status: "unavailable" });
}
console.log("Passed signed target read, selector binding, target identity, key, gate and expiry checks");
