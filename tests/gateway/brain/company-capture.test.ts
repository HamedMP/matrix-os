import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { CollaborationAuthority } from "../../../packages/gateway/src/collaboration/authority.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { bootstrapCompanyBrainDatabase, type CompanyBrainDatabase } from "../../../packages/gateway/src/company-brain/database.js";
import { CompanyBrainService } from "../../../packages/gateway/src/company-brain/service.js";
import { allowAllOrganizationPrecondition, collaborationActors as actors, collaborationIds as ids, createCollaborationTestDatabase, type CollaborationTestDatabase } from "../collaboration-test-support.js";

const at = new Date("2026-12-08T10:00:00.000Z");
const projectScope = "10000000-0000-4000-8000-000000000030";
const childScope = "10000000-0000-4000-8000-000000000031";

describe("Company Brain stores only messages sent to Matrix (C-10)", () => {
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
    await repository.createDirectScope({ scopeId: projectScope, organizationId: "org_team", ownerId: actors.owner, kind: "project", resourceId: "company_capture", authorityRuntimeId: ids.runtime });
    await repository.createDirectScope({ scopeId: childScope, organizationId: "org_team", ownerId: actors.owner, kind: "chat", resourceId: "company_capture_chat", authorityRuntimeId: ids.runtime });
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", projectScope).execute();
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "shared", membership_mode: "inherited", parent_scope_id: projectScope, execution_generation: 1, execution_eligibility: {} }).where("id", "=", childScope).execute();
    const authority = new CollaborationAuthority(repository, { now: () => at, organizationPrecondition: allowAllOrganizationPrecondition });
    service = new CompanyBrainService({ db, authority, ownerId: actors.owner, now: () => at });
  });
  afterEach(async () => { await fixture.destroy(); });

  const base = {
    approval: { ownerId: actors.owner, organizationId: "org_team", scopeId: projectScope },
    appId: "A123", teamId: "T123", channelId: "C123", eventId: "Ev1", ts: "1796724000.000100",
  };

  it("stores exactly the mention and Matrix's reply, idempotently", async () => {
    const mention = await service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, kind: "mention", text: "@Matrix what did we decide on pricing?" });
    const reply = await service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, eventId: "Ev2", kind: "matrix_reply", text: "Pricing stays at $20 [1]." });
    expect(await service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, kind: "mention", text: "@Matrix what did we decide on pricing?" })).toEqual(mention);
    const rows = await db.selectFrom("company_brain_sender_captures").select(["title", "text"]).where("scope_id", "=", projectScope).orderBy("title").execute();
    expect(rows).toEqual([
      { title: "Matrix reply in Slack", text: "Pricing stays at $20 [1]." },
      { title: "Slack message to Matrix", text: "@Matrix what did we decide on pricing?" },
    ]);
    expect(await db.selectFrom("company_brain_documents").select("source_id").execute()).toEqual([]);
    expect(reply.sourceId).not.toBe(mention.sourceId);
  });

  it("refuses anything carrying thread or channel context, and unknown kinds", async () => {
    for (const extra of [{ context: "earlier thread" }, { threadText: "Bob: secret" }, { members: ["U1"] }, { boundedThreadContext: "x" }]) {
      await expect(service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, kind: "mention", text: "hi", ...extra })).rejects.toThrow();
    }
    await expect(service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, kind: "channel_history", text: "hi" })).rejects.toThrow();
    await expect(service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, kind: "mention", text: "x".repeat(8_001) })).rejects.toThrow();
    expect(await db.selectFrom("company_brain_documents").select("source_id")
      .unionAll(db.selectFrom("company_brain_sender_captures").select("source_id")).execute()).toEqual([]);
  });
});
