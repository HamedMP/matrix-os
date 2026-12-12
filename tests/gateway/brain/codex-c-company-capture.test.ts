import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Kysely } from "kysely";
import { bootstrapChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { CollaborationAuthority } from "../../../packages/gateway/src/collaboration/authority.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { bootstrapCompanyBrainDatabase, type CompanyBrainDatabase } from "../../../packages/gateway/src/company-brain/database.js";
import { CompanyBrainError, CompanyBrainService } from "../../../packages/gateway/src/company-brain/service.js";
import { allowAllOrganizationPrecondition, collaborationActors as actors, collaborationIds as ids, createCollaborationTestDatabase, type CollaborationTestDatabase } from "../collaboration-test-support.js";

const at = new Date("2026-12-08T10:00:00.000Z");
const projectScope = "10000000-0000-4000-8000-000000000040";
const childScope = "10000000-0000-4000-8000-000000000041";

describe("Codex P1-14: Company Brain refuses private Slack messages until a verified audience exists (C-11)", () => {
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
    await repository.createDirectScope({ scopeId: projectScope, organizationId: "org_team", ownerId: actors.owner, kind: "project", resourceId: "company_private", authorityRuntimeId: ids.runtime });
    await repository.createDirectScope({ scopeId: childScope, organizationId: "org_team", ownerId: actors.owner, kind: "chat", resourceId: "company_private_chat", authorityRuntimeId: ids.runtime });
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", projectScope).execute();
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "shared", membership_mode: "inherited", parent_scope_id: projectScope, execution_generation: 1, execution_eligibility: {} }).where("id", "=", childScope).execute();
    const authority = new CollaborationAuthority(repository, { now: () => at, organizationPrecondition: allowAllOrganizationPrecondition });
    service = new CompanyBrainService({ db, authority, ownerId: actors.owner, now: () => at });
  });
  afterEach(async () => { await fixture.destroy(); });

  const base = {
    approval: { ownerId: actors.owner, organizationId: "org_team", scopeId: projectScope },
    appId: "A123", teamId: "T123", eventId: "Ev1", ts: "1796724000.000100",
  };
  const stored = () => db.selectFrom("company_brain_documents").select("title").where("scope_id", "=", projectScope)
    .unionAll(db.selectFrom("company_brain_sender_captures").select("title").where("scope_id", "=", projectScope)).execute();

  it("refuses a DM to Matrix, whatever channel id it names", async () => {
    for (const channelId of ["D123", "C123"]) {
      await expect(service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, channelId, kind: "dm", text: "private note to Matrix" }))
        .rejects.toMatchObject({ code: "forbidden" } satisfies Partial<CompanyBrainError>);
    }
    expect(await stored()).toEqual([]);
  });

  it("refuses mentions, thread replies and Matrix's replies in a DM or a group conversation", async () => {
    for (const channelId of ["D123", "G123"]) {
      for (const kind of ["mention", "thread_reply", "matrix_reply"] as const) {
        await expect(service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, channelId, kind, text: "between participants only" }))
          .rejects.toMatchObject({ code: "forbidden" });
      }
    }
    expect(await stored()).toEqual([]);
  });

  it("still stores a message from a channel bound to the project", async () => {
    await service.captureMatrixMessage(projectScope, childScope, actors.owner, { ...base, channelId: "C123", kind: "mention", text: "@Matrix what did we decide?" });
    expect(await stored()).toEqual([{ title: "Slack message to Matrix" }]);
  });
});
