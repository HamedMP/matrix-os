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

describe("Codex r2 P1-9: a captured Slack message is readable only by the person who sent it (C-11)", () => {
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

  it("hides the message and Matrix's reply to it from every other project reader, on every read", async () => {
    const mention = await capture("Ev1", "mention", "@Matrix what did we decide on pricing?");
    const reply = await capture("Ev2", "matrix_reply", "Pricing stays at $20.");
    await service.publish(projectScope, actors.owner, { sourceId: manualId, audienceScopeId: projectScope, title: "Pricing memo", text: "The pricing memo is public to the project.",
      permalink: "https://example.com/pricing", sourceUpdatedAt: at.toISOString(), expectedRevision: 0 });

    // The sender reads both.
    expect((await service.get(projectScope, actors.editor, mention.sourceId)).text).toBe("@Matrix what did we decide on pricing?");
    expect((await service.search(projectScope, actors.editor, query)).map((row) => row.sourceId).sort()).toEqual([manualId, mention.sourceId, reply.sourceId].sort());
    // Both members receive the inherited Chat. Its evidence is limited to the Project's audience.
    const shared = await service.retrieveForRun(projectScope, childScope, actors.editor, { ...query, limit: 1 });
    expect(shared.sources.map((row) => row.sourceId)).toEqual([manualId]);
    expect((await service.retrieveForRun(projectScope, childScope, actors.editor, query)).sources.map((row) => row.sourceId)).toEqual([manualId]);
    const proof = (row: { sourceId: string; incarnation: string; revision: number }) => ({ sourceId: row.sourceId, incarnation: row.incarnation, revision: row.revision });
    await expect(service.verifyEvidence(projectScope, actors.editor, [proof(mention)])).rejects.toMatchObject({ code: "forbidden" });

    // Another project reader (here the owner) gets only what was published to the project.
    for (const row of [mention, reply]) await expect(service.get(projectScope, actors.owner, row.sourceId)).rejects.toMatchObject({ code: "not_found" });
    expect((await service.search(projectScope, actors.owner, query)).map((row) => row.sourceId)).toEqual([manualId]);
    expect((await service.retrieveForRun(projectScope, childScope, actors.owner, query)).sources.map((row) => row.sourceId)).toEqual([manualId]);
    await expect(service.verifyEvidence(projectScope, actors.owner, [proof(mention)])).rejects.toMatchObject({ code: "forbidden" });
    const exported = await service.export(projectScope, actors.owner);
    expect(exported.documents.map((row) => row.sourceId)).toEqual([manualId]);
    expect(exported.withheldSlackMessages).toBe(2);
  });

  it("lets the owner read a message the owner sent, and never re-issues a capture to another sender", async () => {
    const mine = await capture("Ev3", "mention", "@Matrix remind me about pricing", actors.owner);
    expect((await service.get(projectScope, actors.owner, mine.sourceId)).text).toContain("remind me");
    await expect(service.get(projectScope, actors.editor, mine.sourceId)).rejects.toMatchObject({ code: "not_found" });
    expect(await service.search(projectScope, actors.editor, query)).toEqual([]);
    const exported = await service.export(projectScope, actors.owner);
    expect(exported.documents.map((row) => row.sourceId)).toEqual([mine.sourceId]);
    expect(exported.withheldSlackMessages).toBe(0);
    // The same event replayed for the same sender is idempotent; for anyone else it is refused.
    expect(await capture("Ev3", "mention", "@Matrix remind me about pricing", actors.owner)).toEqual(mine);
    await expect(capture("Ev3", "mention", "@Matrix remind me about pricing", actors.editor)).rejects.toMatchObject({ code: "conflict" });
  });

  it("stores the sender on the row, and adds the column to a database created before it existed", async () => {
    await service.publish(projectScope, actors.owner, { sourceId: manualId, audienceScopeId: projectScope, title: "Pricing memo", text: "The pricing memo is public to the project.",
      permalink: "https://example.com/pricing", sourceUpdatedAt: at.toISOString(), expectedRevision: 0 });
    // A database from before the column: the manual publication survives the upgrade, for everyone.
    await sql`ALTER TABLE company_brain_documents DROP COLUMN audience_actor_id`.execute(db);
    await bootstrapCompanyBrainDatabase(db);
    await bootstrapCompanyBrainDatabase(db);
    expect((await service.get(projectScope, actors.editor, manualId)).sourceId).toBe(manualId);
    const mention = await capture("Ev4", "thread_reply", "pricing follow-up");
    const rows = await db.selectFrom("company_brain_documents").select(["source_id", "audience_actor_id"]).execute();
    expect(rows).toEqual([{ source_id: manualId, audience_actor_id: null }]);
    const captures = await db.selectFrom("company_brain_sender_captures").select(["source_id", "audience_actor_id"]).execute();
    expect(captures).toEqual([{ source_id: mention.sourceId, audience_actor_id: actors.editor }]);
  });
});
