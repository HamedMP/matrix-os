import { sql, type Kysely, type Transaction } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { CollaborationChatScopeService } from "../../packages/gateway/src/collaboration/chat-scope.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import {
  collaborationActors,
  collaborationExecutionEligibility,
  collaborationIds,
  createRealCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

type TestDatabase = CollaborationTestDatabase["db"] extends Kysely<infer Database> ? Database : never;
const realDescribe = process.env.MATRIX_TEST_POSTGRES_URL ? describe : describe.skip;
const now = "2026-09-17T12:00:00.000Z";
const affectedScopeId = "6aed8d12-f6c8-4c10-90b2-1e51fcc738e3";
const eligibility = collaborationExecutionEligibility();

realDescribe("CollaborationChatScopeService PostgreSQL capability lifecycle", () => {
  let fixture: CollaborationTestDatabase;

  beforeEach(async () => {
    fixture = await createRealCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await fixture.db.insertInto("chats").values({
      id: collaborationIds.chat,
      owner_type: "personal",
      owner_id: collaborationActors.owner,
      create_request_id: "req_capability_race",
      project_id: null,
      title: "Capability race",
      lifecycle: "active",
      attention: "none",
      collaboration: null,
      user_state: null,
      shell_state: null,
      fork_provenance: null,
      last_message_preview: null,
      current_selection: null,
      bound_driver_kind: null,
      bound_instance_id: null,
      bound_at_turn_id: null,
      created_at: now,
      updated_at: now,
    }).execute();
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  it("does not strand a scope when activation races capability reconciliation and startup repeats it", async () => {
    const service = createService(fixture);
    const preflight = await service.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
    });

    await Promise.all([
      service.shareChat({
        ownerId: collaborationActors.owner,
        organizationId: "org_matrix_team",
        chatId: collaborationIds.chat,
        clientRequestId: "50000000-0000-4000-8000-000000000010",
        payloadHash: "a".repeat(64),
        expectedChatRevision: 0,
        confirmationToken: preflight.confirmationToken!,
      }),
      service.reconcileExecutionEligibility({ executionGeneration: 9, eligibility }),
    ]);

    const scope = await fixture.db.selectFrom("collaboration_scopes")
      .select(["execution_generation", "execution_eligibility"])
      .where("id", "=", affectedScopeId).executeTakeFirstOrThrow();
    expect({ ...scope, execution_generation: Number(scope.execution_generation) })
      .toMatchObject({ execution_generation: 9, execution_eligibility: eligibility });

    const restarted = createService(fixture);
    await expect(restarted.reconcileExecutionEligibility({ executionGeneration: 9, eligibility }))
      .resolves.toEqual({ updated: 0 });
  });

  describe("standalone share races (spec 2789 §19 TS-03)", () => {
    const projectScopeId = "6aed8d12-f6c8-4c10-90b2-1e51fcc73801";
    const inheritedScopeId = "6aed8d12-f6c8-4c10-90b2-1e51fcc73802";
    const share = (service: CollaborationChatScopeService, confirmationToken: string) => service.shareChat({
      ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000020", payloadHash: "a".repeat(64),
      expectedChatRevision: 0, confirmationToken,
    });

    /**
     * Holds `hold` open on its own connection until a share on another connection is blocked behind it,
     * then commits, so the share resumes against the committed rows.
     */
    async function raceAgainstHeldTransaction<T>(
      hold: (trx: Transaction<TestDatabase>) => Promise<void>,
      contender: () => Promise<T>,
    ): Promise<PromiseSettledResult<T>> {
      let release!: () => void;
      const released = new Promise<void>((resolve) => { release = resolve; });
      let held!: () => void;
      const holding = new Promise<void>((resolve) => { held = resolve; });
      const holder = fixture.db.transaction().execute(async (trx) => {
        await hold(trx);
        held();
        await released;
      });
      await holding;
      const result = Promise.allSettled([contender()]);
      try {
        for (let attempt = 0; attempt < 200; attempt += 1) {
          const waiting = await sql<{ count: string }>`SELECT count(*)::text AS count FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`.execute(fixture.db);
          if (Number(waiting.rows[0]?.count ?? 0) > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      } finally {
        release();
      }
      await holder;
      return (await result)[0]!;
    }

    async function insertScope(db: Kysely<TestDatabase> | Transaction<TestDatabase>, input: {
      id: string; kind: "chat" | "project"; resourceId: string; parentScopeId?: string;
    }): Promise<void> {
      await db.insertInto("collaboration_scopes").values({
        id: input.id, owner_type: "personal", owner_id: collaborationActors.owner, organization_id: "org_matrix_team",
        kind: input.kind, resource_id: input.resourceId, parent_scope_id: input.parentScopeId ?? null,
        membership_mode: input.parentScopeId ? "inherited" : "direct", lifecycle: "shared", revision: 1, auth_epoch: 1,
        authority_runtime_id: collaborationIds.runtime, authority_generation: 1, execution_generation: null,
        execution_eligibility: null, created_at: now, updated_at: now, deleted_at: null,
      }).execute();
    }

    it("refuses a share that waited behind a project move holding the Chat row", async () => {
      const service = createService(fixture);
      const preflight = await service.preflight({ ownerId: collaborationActors.owner,
        organizationId: "org_matrix_team", chatId: collaborationIds.chat });
      const outcome = await raceAgainstHeldTransaction(async (trx) => {
        await trx.updateTable("chats").set({ project_id: "project_team" })
          .where("id", "=", collaborationIds.chat).execute();
      }, () => share(service, preflight.confirmationToken!));

      expect(outcome).toMatchObject({ status: "rejected", reason: { code: "project_access" } });
      expect(await fixture.db.selectFrom("collaboration_scopes").select("id").execute()).toEqual([]);
      const chat = await fixture.db.selectFrom("chats").select(["collaboration", "project_id"])
        .where("id", "=", collaborationIds.chat).executeTakeFirstOrThrow();
      expect(chat).toEqual({ collaboration: null, project_id: "project_team" });
    });

    it("refuses a share whose scope insert conflicted with a concurrently bound inherited scope", async () => {
      const service = createService(fixture);
      await insertScope(fixture.db, { id: projectScopeId, kind: "project", resourceId: "project_team" });
      const preflight = await service.preflight({ ownerId: collaborationActors.owner,
        organizationId: "org_matrix_team", chatId: collaborationIds.chat });
      const outcome = await raceAgainstHeldTransaction(async (trx) => {
        await insertScope(trx, { id: inheritedScopeId, kind: "chat", resourceId: collaborationIds.chat, parentScopeId: projectScopeId });
      }, () => share(service, preflight.confirmationToken!));

      expect(outcome).toMatchObject({ status: "rejected", reason: { code: "project_access" } });
      const scopes = await fixture.db.selectFrom("collaboration_scopes").select(["id", "membership_mode", "lifecycle"])
        .orderBy("id").execute();
      expect(scopes).toEqual([
        { id: projectScopeId, membership_mode: "direct", lifecycle: "shared" },
        { id: inheritedScopeId, membership_mode: "inherited", lifecycle: "shared" },
      ]);
      expect(await fixture.db.selectFrom("collaboration_members").select("actor_id").execute()).toEqual([]);
      const chat = await fixture.db.selectFrom("chats").select("collaboration")
        .where("id", "=", collaborationIds.chat).executeTakeFirstOrThrow();
      expect(chat.collaboration).toBeNull();
    });
  });
});

function createService(fixture: CollaborationTestDatabase): CollaborationChatScopeService {
  return new CollaborationChatScopeService(fixture.db, {
    runtimeId: collaborationIds.runtime,
    preflightSecret: "0123456789abcdef0123456789abcdef",
    now: () => new Date(now),
    createScopeId: () => affectedScopeId,
  });
}
