/**
 * Spec 2789 §19 (ENG-767): Stop sharing races on real PostgreSQL with separate connections.
 * Fault detected: two writers that both pass a pre-read and both commit (double stop, or a stop
 * that commits over a concurrent grant change). Every racer queues on the held scope row lock
 * before the holder releases, so the order is decided by PostgreSQL, not by the test.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { CollaborationCapabilityRepository } from "../../packages/gateway/src/collaboration/capability-repository.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import {
  collaborationActors,
  collaborationIds,
  createRealCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

const realDescribe = process.env.MATRIX_TEST_POSTGRES_URL ? describe : describe.skip;
const now = new Date("2026-12-10T12:00:00.000Z");
const scopeId = collaborationIds.scope;
const grantId = "20000000-0000-4000-8000-000000000001";

function request(index: number): string {
  return `50000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

realDescribe("Chat Stop sharing on PostgreSQL", () => {
  let fixture: CollaborationTestDatabase;
  let repository: CollaborationRepository;
  let capabilities: CollaborationCapabilityRepository;

  beforeEach(async () => {
    fixture = await createRealCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await seed(fixture);
    repository = new CollaborationRepository(fixture.db, { now: () => now });
    capabilities = new CollaborationCapabilityRepository(fixture.db, { now: () => now, createId: () => grantId });
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  const stop = (index: number) => repository.stopChatSharing({
    scopeId, actorId: collaborationActors.owner, clientRequestId: request(index),
    expectedRevision: 1, payloadHash: "a".repeat(64),
  });

  it("commits exactly one of two concurrent stops; the loser sees already_stopped", async () => {
    const results = await whileScopeLocked(fixture, 2, () => [stop(1), stop(2)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "already_stopped" });
    expect(await auditCount(fixture)).toBe(1);
  });

  it("returns one receipt to two concurrent deliveries of the same request", async () => {
    const results = await whileScopeLocked(fixture, 2, () => [stop(3), stop(3)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const [left, right] = results as Array<PromiseFulfilledResult<Awaited<ReturnType<typeof stop>>>>;
    expect(left!.value.receipt).toEqual(right!.value.receipt);
    expect(await auditCount(fixture)).toBe(1);
  });

  it("resolves a stop racing a grant revocation once", async () => {
    const results = await whileScopeLocked(fixture, 2, () => [
      stop(4),
      capabilities.revokeGrant({
        scopeId, actorId: collaborationActors.owner, grantId, clientRequestId: request(5),
        expectedRevision: 1, expectedGrantRevision: 1, payloadHash: "b".repeat(64),
      }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(["stale_revision", "conflict"]).toContain((rejected.reason as { code: string }).code);
    const scope = await fixture.db.selectFrom("collaboration_scopes").select(["lifecycle", "revision"])
      .where("id", "=", scopeId).executeTakeFirstOrThrow();
    expect(Number(scope.revision)).toBe(2);
    expect((await fixture.db.selectFrom("collaboration_grants").select("state").where("id", "=", grantId)
      .executeTakeFirstOrThrow()).state).toBe("revoked");
  });
});

/** Hold the scope row lock on its own connection until `waiters` other sessions queue on it, then release. */
async function whileScopeLocked<T>(
  fixture: CollaborationTestDatabase,
  waiters: number,
  start: () => Array<Promise<T>>,
): Promise<Array<PromiseSettledResult<T>>> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let locked: () => void = () => undefined;
  const isLocked = new Promise<void>((resolve) => { locked = resolve; });
  const holder = fixture.db.transaction().execute(async (trx) => {
    await trx.selectFrom("collaboration_scopes").select("id").where("id", "=", scopeId).forUpdate().execute();
    locked();
    await released;
  });
  await isLocked;
  const racers = start().map((promise) => promise.then(
    (value) => ({ status: "fulfilled", value }) as PromiseFulfilledResult<T>,
    (reason: unknown) => ({ status: "rejected", reason }) as PromiseRejectedResult,
  ));
  const deadline = Date.now() + 4_000;
  for (;;) {
    const waiting = await sql<{ count: string }>`SELECT count(*)::text AS count FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND datname = current_database()`.execute(fixture.db);
    if (Number(waiting.rows[0]?.count ?? 0) >= waiters) break;
    if (Date.now() > deadline) throw new Error("Racers never queued on the scope lock");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  release();
  await holder;
  return Promise.all(racers);
}

async function auditCount(fixture: CollaborationTestDatabase): Promise<number> {
  const rows = await fixture.db.selectFrom("collaboration_audit").select("id")
    .where("action", "=", "scope.sharing_stopped").execute();
  return rows.length;
}

async function seed(fixture: CollaborationTestDatabase): Promise<void> {
  const at = now.toISOString();
  await fixture.db.insertInto("chats").values({
    id: collaborationIds.chat, owner_type: "personal", owner_id: collaborationActors.owner,
    create_request_id: "req_stop_race", project_id: null, title: "Stop race", lifecycle: "active",
    attention: "none", revision: 1,
    collaboration: JSON.stringify({ scopeId, mode: "discussion_only", executionFenced: true }),
    user_state: null, shell_state: null, fork_provenance: null, last_message_preview: null,
    current_selection: null, bound_driver_kind: null, bound_instance_id: null, bound_at_turn_id: null,
    created_at: at, updated_at: at,
  }).execute();
  await fixture.db.insertInto("collaboration_scopes").values({
    id: scopeId, owner_type: "personal", owner_id: collaborationActors.owner, organization_id: "org_matrix_team",
    kind: "chat", resource_id: collaborationIds.chat, parent_scope_id: null, membership_mode: "direct",
    lifecycle: "shared", revision: 1, auth_epoch: 1, authority_runtime_id: collaborationIds.runtime,
    authority_generation: 1, execution_generation: null, execution_eligibility: null,
    created_at: at, updated_at: at, deleted_at: null,
  }).execute();
  await fixture.db.insertInto("collaboration_members").values({
    scope_id: scopeId, actor_id: collaborationActors.owner, role: "owner", status: "accepted",
    organization_id: "org_matrix_team", invitation_id: null, invited_by: collaborationActors.owner,
    accepted_at: at, expires_at: null, revision: 1, joined_at: at, updated_at: at,
  }).execute();
  await fixture.db.insertInto("collaboration_grants").values({
    id: grantId, scope_id: scopeId, organization_id: "org_matrix_team", audience_kind: "member",
    audience_actor_id: collaborationActors.editor, preset: "contributor", state: "active", policy_version: "v1",
    source_id: null, legacy_ceiling: null, expires_at: null, revision: 1, created_by: collaborationActors.owner,
    created_at: at, updated_at: at, revoked_at: null,
  }).execute();
}
