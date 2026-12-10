import { randomUUID } from "node:crypto";
import { type Kysely, sql } from "kysely";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "../collaboration-test-support.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { RUN_POLICY_MEDIA_TYPE } from "@matrix-os/contracts/ai-accounts";
import { createAccountPoolClient } from "../../../packages/ui/src/ai-accounts/pool-client.js";
import { createAccountPoolRoutes } from "../../../packages/gateway/src/ai-accounts/pool-routes.js";
import { AccountPoolRepository } from "../../../packages/gateway/src/ai-accounts/repository.js";
import { createAccountSwitcher, SwitchEventRepository } from "../../../packages/gateway/src/ai-accounts/switch-events.js";

let db: Kysely<any>;
let store: CollaborationTestDatabase;
beforeEach(async () => {
  store = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
  db = store.db;
});
afterEach(async () => { await store?.destroy(); });

async function fixture(labels = ["Source", "Next", "Last"]) {
  const repository = new AccountPoolRepository(db);
  const events = new SwitchEventRepository(db);
  await repository.bootstrap();
  await events.bootstrap();
  const pool = await repository.update({ harness: "claude", baseRevision: 0, onLimit: "switch", autoContinue: false,
    members: labels.map((label) => ({ accountRef: label, label, provider: "anthropic", kind: "team_seat", enabled: true })) });
  const env = { MATRIX_FLAGS: "all" };
  const switcher = createAccountSwitcher({ env, pool: async () => repository, events: async () => events, homePath: "/tmp/unused" });
  const app = createAccountPoolRoutes({ env, runtimeOwnerId: "owner", getOwnerId: (c) => c.req.header("x-test-principal") ?? null,
    isInteractiveOwner: (c) => !c.req.header("x-test-delegated"), repository: async () => repository });
  const client = createAccountPoolClient((path, init) => {
    const headers = new Headers(init.headers);
    headers.set("x-test-principal", "owner");
    return app.request(path, { ...init, headers });
  });
  const [source, next, last] = pool.members;
  const signal = (memberId: string) => ({ harness: "claude" as const, model: "model", window: "5h" as const, memberId,
    sessionRef: randomUUID(), limitEventId: randomUUID(), observedAt: new Date().toISOString(),
    resetsAt: new Date(Date.now() + 300_000).toISOString() });
  const post = (member: string, observationId: string, principal = "owner") => app.request(`/api/ai/accounts/pool/${member}/reset-limit`, {
    method: "POST", headers: { "content-type": "application/json", "x-test-principal": principal }, body: JSON.stringify({ observationId }),
  });
  return { client, app, events, switcher, signal, post, pool, source: source!, next: next!, last: last! };
}

it("resets only the observed member, keeps the paused run and records the owner's retry once", async () => {
  const { client, app, events, switcher, signal, source, next, last } = await fixture();
  const input = signal(next.id);
  const paused = await switcher.onLimitSignal(input);
  const other = await switcher.onLimitSignal(signal(last.id));
  const read = () => client.get("claude");
  expect((await read()).members[1]?.observedLimit).toEqual({ id: paused.id, observedAt: input.observedAt, cooldownUntil: input.resetsAt });
  for (const accept of ["application/json", RUN_POLICY_MEDIA_TYPE]) {
    const legacy = await app.request("/api/ai/accounts/pool?harness=claude", { headers: { accept, "x-test-principal": "owner" } });
    expect((await legacy.json()).members[1]).not.toHaveProperty("observedLimit");
  }
  expect((await switcher.selectForNewRun("claude", source.id)).outcome).toBe("exhausted");
  const receipt = await client.resetLimit!(next.id, paused.id);
  expect(receipt).toMatchObject({ memberId: next.id, observationId: paused.id });
  expect(await client.resetLimit!(next.id, paused.id)).toEqual(receipt);
  expect((await switcher.onLimitSignal(input)).id).toBe(paused.id);
  const updated = await read();
  expect(updated.members[1]?.observedLimit).toBeUndefined();
  expect(updated.members[2]?.observedLimit?.id).toBe(other.id);
  expect((await switcher.selectForNewRun("claude", source.id)).to?.id).toBe(next.id);
  expect(await events.currentOffer(paused.id)).toEqual(paused);
  const audit = await db.selectFrom("ai_account_pool_limit_resets").selectAll().execute();
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ owner_id: "owner", harness: "claude", member_id: next.id, observation_id: paused.id });
});

it("rejects foreign, stale and excessive resets and rolls back if the audit write fails", async () => {
  const { app, client, switcher, signal, post, next } = await fixture();
  const a = await switcher.onLimitSignal(signal(next.id));
  const b = await switcher.onLimitSignal(signal(next.id));
  expect((await app.request(`/api/ai/accounts/pool/${next.id}/reset-limit`, { method: "POST",
    headers: { "content-type": "application/json", "x-test-principal": "owner", "x-test-delegated": "true" },
    body: JSON.stringify({ observationId: b.id }) })).status).toBe(403);
  expect((await post(next.id, b.id, "foreign")).status).toBe(403);
  expect((await post(next.id, b.id, "")).status).toBe(401);
  expect((await post(next.id, a.id)).status).toBe(409);
  expect((await post(next.id, "bad")).status).toBe(400);
  expect((await post(randomUUID(), b.id)).status).toBe(404);
  await sql`ALTER TABLE ai_account_pool_limit_resets ADD CONSTRAINT simulate_failure CHECK (false)`.execute(db);
  expect((await post(next.id, b.id)).status).toBe(503);
  expect((await client.get("claude")).members[1]?.observedLimit?.id).toBe(b.id);
  await sql`ALTER TABLE ai_account_pool_limit_resets DROP CONSTRAINT simulate_failure`.execute(db);
  await sql`ALTER TABLE ai_account_pool_members ADD CONSTRAINT simulate_clear_failure
    CHECK (last_reset_at IS NULL)`.execute(db);
  expect((await post(next.id, b.id)).status).toBe(503);
  expect(await db.selectFrom("ai_account_pool_limit_resets").selectAll().execute()).toEqual([]);
  await sql`ALTER TABLE ai_account_pool_members DROP CONSTRAINT simulate_clear_failure`.execute(db);
  expect((await post(next.id, b.id)).status).toBe(200);
  const c = await switcher.onLimitSignal(signal(next.id));
  const limited = await post(next.id, c.id);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("60");
  expect((await post(next.id, b.id)).status).toBe(200);
  expect((await client.get("claude")).members[1]?.observedLimit?.id).toBe(c.id);
});

it("bounds resets across the owner's pool and admits another reset after the rolling minute", async () => {
  const { pool, signal, switcher, post } = await fixture(Array.from({ length: 7 }, (_, index) => "seat" + index));
  const observations: { member: typeof pool.members[number]; event: Awaited<ReturnType<typeof switcher.onLimitSignal>> }[] = [];
  for (const member of pool.members) {
    const event = await switcher.onLimitSignal(signal(member.id));
    observations.push({ member, event });
  }
  const reset = ({ member, event }: typeof observations[number]) => post(member.id, event.id);
  const responses: Response[] = [];
  if (process.env.MATRIX_TEST_POSTGRES_URL) {
    responses.push(...await Promise.all(observations.map(reset)));
  } else {
    for (const observation of observations) responses.push(await reset(observation));
  }
  expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 429]);
  const refused = observations[responses.findIndex((response) => response.status === 429)]!;
  await sql`UPDATE ai_account_pool_limit_resets SET reset_at = reset_at - interval '61 seconds'`.execute(db);
  expect((await reset(refused)).status).toBe(200);
});

it("ignores expired and pre-reset observations and permits a fresh limit without an estimated end", async () => {
  const { client, next, signal, switcher, post } = await fixture();
  const old = { ...signal(next.id), observedAt: new Date(Date.now() - 3000).toISOString() };
  const event = await switcher.onLimitSignal(old);
  expect((await post(next.id, event.id)).status).toBe(200);
  await switcher.onLimitSignal({ ...old, limitEventId: randomUUID() });
  await switcher.onLimitSignal({ ...signal(next.id), resetsAt: new Date(Date.now() - 1000).toISOString() });
  expect((await client.get("claude")).members[1]?.observedLimit).toBeUndefined();
  const fresh = await switcher.onLimitSignal({ ...signal(next.id), resetsAt: null });
  expect((await client.get("claude")).members[1]?.observedLimit).toMatchObject({ id: fresh.id, cooldownUntil: null });
});
