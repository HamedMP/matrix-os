import { afterEach, beforeEach, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { randomUUID } from "node:crypto";
import { createBoardService, HEAVY_SLOT_HOLD_MS } from "../../../packages/gateway/src/agents/mission/board-service.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { localFleetSource } from "../../../packages/gateway/src/agents/mission/operations.js";
import { createAgentsTestDb, OWNER } from "./support.js";

let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
let board: ReturnType<typeof createBoardService>;
let clock: number;
beforeEach(async () => {
  fixture = await createAgentsTestDb();
  const db = fixture.db as unknown as Kysely<MissionDatabase>;
  await bootstrapMissionDatabase(db);
  clock = Date.now();
  board = createBoardService({ db, fleet: localFleetSource("build"), heavySlots: 1, now: () => new Date(clock) });
});
afterEach(() => fixture.close());

it("a retried reservation uses one slot shared with Mission Control and frees it on release", async () => {
  const request = { action: "acquire" as const, requestId: randomUUID(), label: "typecheck" };
  const acquired = await board.heavy(OWNER, "build", request);
  expect(acquired.state).toBe("admitted");
  expect(await board.heavy(OWNER, "build", request)).toEqual(acquired);
  const queued = await board.enqueueHeavy(OWNER, { computerId: "build", kind: "command", label: "build", detail: "", estimate: null, runOn: null });
  await expect(board.startAnyway(OWNER, queued.id)).rejects.toMatchObject({ code: "rate_limited" });
  expect((await board.heavy(OWNER, "build", { action: "release", requestId: request.requestId })).state).toBe("released");
  expect((await board.heavy(OWNER, "build", request)).state).toBe("released");
  expect((await board.startAnyway(OWNER, queued.id)).state).toBe("started_anyway");
});

it("reports busy, can renew a live slot, and never resurrects an expired grant", async () => {
  const first = { action: "acquire" as const, requestId: randomUUID(), label: "test" };
  const second = { ...first, requestId: randomUUID() };
  const [a, b] = await Promise.all([board.heavy(OWNER, "build", first), board.heavy(OWNER, "build", second)]);
  expect([a.state, b.state].sort()).toEqual(["admitted", "busy"]);
  const holder = a.state === "admitted" ? first : second;
  const waiting = a.state === "admitted" ? second : first;
  clock += HEAVY_SLOT_HOLD_MS - 1;
  const renew = { action: "renew" as const, requestId: holder.requestId };
  await expect(board.heavy("another-owner", "build", renew)).rejects.toMatchObject({ code: "not_found" });
  expect((await board.heavy(OWNER, "build", renew)).state).toBe("admitted");
  clock += 2;
  expect((await board.heavy(OWNER, "build", waiting)).state).toBe("busy");
  clock += HEAVY_SLOT_HOLD_MS;
  expect((await board.heavy(OWNER, "build", renew)).state).toBe("expired");
  expect((await board.heavy(OWNER, "build", waiting)).state).toBe("admitted");
});
