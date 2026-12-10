import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { sendMissionWorkerQuery } from "../../../packages/platform/src/public-api/mission-worker-channel.ts";
import { buildRuntimeAuthToken } from "../../../packages/platform/src/platform-token.ts";
import { createMissionWorkerTargetRoutes } from "../../../packages/gateway/src/public-api/mission-worker-target.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keys = { algorithm: "RS256", signingKey: privateKey, verificationKey: publicKey };
const query = { operation: "agents.goals.get", goalId: "fixture-goal", runtimeSlot: "preview" };
const machine = { clerkUserId: "owner", machineId: "preview-id", runtimeSlot: "preview", handle: "shared",
  substrate: "vps", status: "running", publicIPv4: "192.0.2.1" };
const admitted = { ownerId: "owner", caller: { kind: "owner" }, scope: "agents.read",
  sourceSlot: "primary", operation: query.operation, expiresAt: Math.floor(Date.now()/1000) + 60 };
let calls = 0;
const expected = { status: "ok", operation: query.operation, goalId: query.goalId, count: 0, children: [] };
const routes = createMissionWorkerTargetRoutes({
  local: () => ({ ownerId: "owner", runtimeSlot: "preview", machineId: "preview-id" }),
  verificationKey: async () => publicKey, isEnabled: async () => true, isTokenRevoked: () => false,
  read: async (owner, selector) => { assert.equal(owner, "owner"); assert.deepEqual(selector, query); return expected; },
});
const channel = { platformSecret: "in-memory-channel-fixture",
  fetchImpl: async (url, init) => {
    calls++;
    assert.equal(new URL(url).pathname, "/api/internal/mission/goal-workers");
    assert.equal(init.redirect, "error");
    const headers = new Headers(init.headers);
    assert.deepEqual([...headers.keys()].sort(), ["authorization","content-type","x-matrix-mission-worker-grant"]);
    assert.equal(headers.get("authorization"), "Bearer " + buildRuntimeAuthToken(machine, channel.platformSecret));
    return routes.request("/", init);
  },
};
const run = (target, user = admitted) => sendMissionWorkerQuery(channel, keys, user, target, query, new AbortController().signal);
assert.deepEqual(await run(machine), expected);
assert.deepEqual(await run({ ...machine, runtimeSlot: "other" }), { status: "denied" });
assert.deepEqual(await run({ ...machine, clerkUserId: "other" }), { status: "denied" });
assert.deepEqual(await run({ ...machine, publicIPv4: null }), { status: "unavailable" });
assert.equal(calls, 1);
console.log("Passed target machine authentication, signed selector, exact destination and offline checks");
