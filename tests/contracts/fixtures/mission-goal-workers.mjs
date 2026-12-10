import assert from "node:assert/strict";
import { MissionGoalWorkersQuerySchema, parseMissionGoalWorkersReply } from "@matrix-os/contracts/mission-goal-workers";

const list = { operation: "agents.goals.list", runtimeSlot: "owned-9a7e0001", goalIds: ["a", "b"] };
const detail = { operation: "agents.goals.get", runtimeSlot: "primary", goalId: "a" };
const counts = [{ goalId: "b", count: 2 }, { goalId: "a", count: 0 }];
const okList = { status: "ok", operation: list.operation, counts };
const child = { nodeId: "node-1", label: "Worker", harness: "shell", state: "working", placement: null, lastProgressAt: "2026-01-02T03:04:05Z" };
const okDetail = { status: "ok", operation: detail.operation, goalId: "a", count: 2, children: [child] };
const unavailable = { status: "unavailable" };
const ids = Array.from({ length: 100 }, (_, i) => String(i));
assert.ok(MissionGoalWorkersQuerySchema.safeParse({ ...list, goalIds: ids }).success);
assert.ok(MissionGoalWorkersQuerySchema.safeParse(detail).success);
for (const query of [
  { ...list, goalIds: [] }, { ...list, goalIds: [...ids, "overflow"] }, { ...list, goalIds: ["a", "a"] },
  { ...detail, runtimeSlot: "../preview" }, { ...detail, goalIds: ["b"] }, { ...list, operation: "agents.goals.create" },
]) assert.equal(MissionGoalWorkersQuerySchema.safeParse(query).success, false);

assert.deepEqual(parseMissionGoalWorkersReply(list, okList), okList);
for (const invalid of [counts.slice(0, 1), [counts[0], counts[0]], [...counts, { goalId: "extra", count: 0 }],
  [counts[0], { goalId: "c", count: 0 }], [counts[0], { goalId: "a", count: -1 }]]) {
  assert.deepEqual(parseMissionGoalWorkersReply(list, { ...okList, counts: invalid }), unavailable);
}
assert.deepEqual(parseMissionGoalWorkersReply(detail, okDetail), okDetail);
assert.deepEqual(parseMissionGoalWorkersReply(detail, { ...okDetail, count: 0, children: [] }),
  { ...okDetail, count: 0, children: [] });
for (const invalid of [okList, { ...okDetail, goalId: "b" }, { ...okDetail, count: 0 },
  { ...okDetail, children: [child, child] }, { ...okDetail, children: [{ ...child, computerName: "unverified" }] },
  { ...okDetail, count: 51, children: Array.from({ length: 51 }, (_, i) => ({ ...child, nodeId: String(i) })) },
  { status: "denied", children: [child] }]) {
  assert.deepEqual(parseMissionGoalWorkersReply(detail, invalid), unavailable);
}
for (const status of ["denied", "unavailable"]) {
  assert.deepEqual(parseMissionGoalWorkersReply(list, { status }), { status });
}
