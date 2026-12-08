import type { Kysely } from "kysely";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, collaborationActors as actors, collaborationIds,
  collaborationExecutionEligibility, type CollaborationTestDatabase } from "./collaboration-test-support.js";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import { CollaborationAuthority } from "../../packages/gateway/src/collaboration/authority.js";
import { createOrganizationPrecondition } from "../../packages/gateway/src/collaboration/organization-precondition.js";
import { CompanyBrainService } from "../../packages/gateway/src/company-brain/service.js";
import { bootstrapCompanyBrainDatabase, type CompanyBrainDatabase } from "../../packages/gateway/src/company-brain/database.js";
import { bootstrapSlackCompanyDatabase, type SlackCompanyDatabase } from "../../packages/gateway/src/slack/database.js";

export const slackFixtureNow = new Date("2026-09-30T11:00:00.000Z");
export const slackChildScopeId = "10000000-0000-4000-8000-000000000002";
/** Same shape as the IDs the Slack thread resolver mints (`chat_slack_` + 40 hex). */
export const slackFixtureChatId = `chat_slack_${"a".repeat(40)}`;

/** One owner database with a shared company Project, its Slack thread Chat and a real Company Brain. */
export async function createSlackMessagingFixture() {
  const ids = { ...collaborationIds, chat: slackFixtureChatId };
  const fixture: CollaborationTestDatabase = await (process.env.MATRIX_TEST_POSTGRES_URL ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
  const db = fixture.db;
  const now = slackFixtureNow;
  await bootstrapChatDatabase(db); await bootstrapCollaborationDatabase(db);
  await bootstrapSlackCompanyDatabase(db as unknown as Kysely<SlackCompanyDatabase>);
  await bootstrapCompanyBrainDatabase(db as unknown as Kysely<CompanyBrainDatabase>);
  const collaboration = new CollaborationRepository(db, { now: () => now });
  await collaboration.createDirectScope({ scopeId: ids.scope, ownerId: actors.owner, organizationId: "org_team", kind: "project", resourceId: "company_project", authorityRuntimeId: ids.runtime });
  await collaboration.createDirectScope({ scopeId: slackChildScopeId, ownerId: actors.owner, organizationId: "org_team", kind: "chat", resourceId: ids.chat, authorityRuntimeId: ids.runtime });
  await db.updateTable("collaboration_scopes").set({ lifecycle: "shared" }).where("id", "=", ids.scope).execute();
  await db.updateTable("collaboration_scopes").set({ lifecycle: "shared", membership_mode: "inherited", parent_scope_id: ids.scope, execution_generation: 1,
    execution_eligibility: JSON.stringify(collaborationExecutionEligibility()) }).where("id", "=", slackChildScopeId).execute();
  await db.insertInto("chats").values({ id: ids.chat, owner_type: "personal", owner_id: actors.owner, create_request_id: "req_slack_fixture", project_id: null,
    title: "Slack company thread", lifecycle: "active", attention: "none", revision: 1, message_count: 0,
    collaboration: JSON.stringify({ scopeId: slackChildScopeId, mode: "shared_ai", executionFenced: true }), user_state: null, shell_state: null,
    fork_provenance: null, last_message_preview: null, current_selection: JSON.stringify({ instanceId: "claude_code_default", model: "opus" }),
    bound_driver_kind: "claude_code", bound_instance_id: "claude_code_default", bound_at_turn_id: null,
    created_at: now.toISOString(), updated_at: now.toISOString() }).execute();
  const organizationPrecondition = createOrganizationPrecondition({
    source: { async assertMembership() {
      return { member: true, expiresAt: new Date(now.getTime() + 20_000).toISOString(), aiSubmission: "members" as const, membershipEpoch: "1" };
    } },
    now: () => now,
  });
  const authority = new CollaborationAuthority(collaboration, { now: () => now, organizationPrecondition });
  const brain = new CompanyBrainService({ db: db as unknown as Kysely<CompanyBrainDatabase>, authority, ownerId: actors.owner, now: () => now });
  return { fixture, db, authority, brain, actors, ids, childScopeId: slackChildScopeId, now };
}
