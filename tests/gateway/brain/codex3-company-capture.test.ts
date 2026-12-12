import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql, type Kysely } from "kysely";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { CollaborationAuthority } from "../../../packages/gateway/src/collaboration/authority.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { bootstrapCompanyBrainDatabase, type CompanyBrainDatabase } from "../../../packages/gateway/src/company-brain/database.js";
import { CompanyBrainService } from "../../../packages/gateway/src/company-brain/service.js";
import { allowAllOrganizationPrecondition, collaborationActors as actors, collaborationIds as ids, createCollaborationTestDatabase, type CollaborationTestDatabase } from "../collaboration-test-support.js";

const at = new Date("2026-12-08T10:00:00.000Z");
const projectScope = "10000000-0000-4000-8000-000000000050";
const childScope = "10000000-0000-4000-8000-000000000051";
const manualId = "b".repeat(64);

describe("Company Brain rollback isolation", () => {
  let fixture: CollaborationTestDatabase;
  let db: Kysely<CompanyBrainDatabase>;
  let service: CompanyBrainService;

  beforeEach(async () => {
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    db = fixture.db as unknown as Kysely<CompanyBrainDatabase>;
    await bootstrapCompanyBrainDatabase(db);
    const repository = new CollaborationRepository(fixture.db, { now: () => at });
    await repository.createDirectScope({ scopeId: projectScope, organizationId: "org_team", ownerId: actors.owner, kind: "project", resourceId: "company_audience", authorityRuntimeId: ids.runtime });
    await repository.createDirectScope({ scopeId: childScope, organizationId: "org_team", ownerId: actors.owner, kind: "chat", resourceId: "company_audience_chat", authorityRuntimeId: ids.runtime });
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", projectScope).execute();
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "shared", membership_mode: "inherited", parent_scope_id: projectScope, execution_generation: 1, execution_eligibility: {} }).where("id", "=", childScope).execute();
    // A second project member: the sender. The owner is then a project reader who did not send the message.
    await fixture.db.insertInto("collaboration_members").values({
      scope_id: projectScope, actor_id: actors.editor, organization_id: "org_team", role: "editor", status: "accepted", invitation_id: null, invited_by: actors.owner,
      accepted_at: at, expires_at: null, joined_at: at, updated_at: at, dispositioned_at: null,
    }).execute();
    const authority = new CollaborationAuthority(repository, { now: () => at, organizationPrecondition: allowAllOrganizationPrecondition });
    service = new CompanyBrainService({ db, authority, ownerId: actors.owner, now: () => at });
  });
  afterEach(async () => { await fixture.destroy(); });

  const base = {
    approval: { ownerId: actors.owner, organizationId: "org_team", scopeId: projectScope },
    appId: "A123", teamId: "T123", channelId: "C123", ts: "1796724000.000100",
  };
  const query = { query: "pricing", limit: 5 };
  const capture = (eventId: string, kind: "mention" | "thread_reply" | "matrix_reply", text: string, sender = actors.editor) =>
    service.captureMatrixMessage(projectScope, childScope, sender, { ...base, eventId, kind, text });

  it("keeps new sender-only captures out of the legacy read relation", async () => {
    const mention = await capture("Ev1", "mention", "private pricing");
    await service.publish(projectScope, actors.owner, { sourceId: manualId, audienceScopeId: projectScope, title: "Pricing memo",
      text: "Public pricing", permalink: "https://example.com/pricing", sourceUpdatedAt: at.toISOString(), expectedRevision: 0 });

    // Pre-WS-7 search, retrieve, export, and get all read this relation without an audience predicate.
    const legacy = db.selectFrom("company_brain_documents").select("source_id").where("scope_id", "=", projectScope);
    expect(await legacy.execute()).toEqual([{ source_id: manualId }]);
    expect(await legacy.where("source_id", "=", mention.sourceId).executeTakeFirst()).toBeUndefined();
    expect((await service.get(projectScope, actors.editor, mention.sourceId)).text).toBe("private pricing");
  });

  it("moves restricted rows from a WS-7 database while retaining their citation identities", async () => {
    // Restore the pre-migration table shape to represent a database last opened by round 2.
    await sql`ALTER TABLE company_brain_documents DROP CONSTRAINT IF EXISTS company_brain_documents_public_audience`.execute(db);
    const oldId = "c".repeat(64);
    await db.insertInto("company_brain_scopes").values({ scope_id: projectScope, organization_id: "org_team", owner_id: actors.owner,
      resource_kind: "project", resource_id: "company_audience", created_at: at }).execute();
    const old = await db.insertInto("company_brain_documents").values({ scope_id: projectScope, source_id: oldId,
      title: "Pricing", text: "Private pricing", permalink: "https://example.com/pricing", source_updated_at: at,
      published_at: at, updated_at: at, revision: 1, byte_count: 22, provenance: "slack_thread",
      deleted_at: null, audience_actor_id: actors.editor }).returning("incarnation").executeTakeFirstOrThrow();

    await bootstrapCompanyBrainDatabase(db);
    await bootstrapCompanyBrainDatabase(db);
    expect(await db.selectFrom("company_brain_documents").select("source_id").execute()).toEqual([]);
    expect(await service.get(projectScope, actors.editor, oldId)).toMatchObject({ incarnation: old.incarnation, revision: 1, text: "Private pricing" });
    expect((await service.search(projectScope, actors.editor, query)).map((row) => row.sourceId)).toEqual([oldId]);
    await expect(service.get(projectScope, actors.owner, oldId)).rejects.toMatchObject({ code: "not_found" });
    expect(await service.export(projectScope, actors.owner)).toMatchObject({ documents: [], withheldSlackMessages: 1 });
  });
});
