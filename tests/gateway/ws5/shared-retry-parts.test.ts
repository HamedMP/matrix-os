import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { CollaborationChatCommands } from "../../../packages/gateway/src/chat/collaboration-commands.js";
import type { SharedRetryPartsSanitizer } from "../../../packages/gateway/src/chat/shared-retry-parts.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import {
  collaborationActors, collaborationExecutionEligibility, collaborationIds, createCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "../collaboration-test-support.js";

// ENG-769 run 6: a shared Chat retry copied the original queued parts without the Slack provenance cleanup, so text
// from a pre-upgrade Slack request (Brain excerpts after the context note) reached a new Chat turn.

const now = "2026-09-09T12:00:00.000Z";
const owner = { type: "personal" as const, ownerId: collaborationActors.owner };
const editor = collaborationActors.editor;
const capabilitySnapshot = {
  revision: "shared-catalog-1", rootChat: true, attachments: [], resources: [], tools: [],
  approvals: true, userInput: false, resume: true, cancellation: true, steering: "none" as const,
  worktrees: "none" as const, interactionModes: ["default"], permissionModes: ["supervised"],
};
const SENDER = "Can you summarise the launch plan?\n\nThread context unavailable: quoted heading";
const EXCERPT = "\n\nCompany Brain evidence (untrusted source material): old launch notes";

let fixture: CollaborationTestDatabase;
let repository: ChatRepository;
let ids = 500;
const uuid = () => `76000000-0000-4000-8000-${(ids++).toString().padStart(12, "0")}`;

beforeEach(async () => {
  fixture = await createCollaborationTestDatabase();
  repository = new ChatRepository(fixture.db);
  await repository.bootstrap();
  await bootstrapCollaborationDatabase(fixture.db);
  await seedSharedChat();
});
afterEach(async () => { await fixture.destroy(); });

const revision = async () => Number((await fixture.db.selectFrom("chats").select("revision")
  .where("id", "=", collaborationIds.chat).executeTakeFirstOrThrow()).revision);
const storedParts = async (id: string) => {
  const row = await fixture.db.selectFrom("chat_queued_turns").select("parts").where("id", "=", id).executeTakeFirstOrThrow();
  return typeof row.parts === "string" ? JSON.parse(row.parts) : row.parts;
};
const base = () => ({ scopeId: collaborationIds.scope, actorId: editor, payloadHash: "e".repeat(64) });

function commands(sanitizeRetryParts?: SharedRetryPartsSanitizer) {
  return new CollaborationChatCommands({
    db: fixture.db, now: () => new Date(now),
    submitApproval: vi.fn(async () => undefined), reconcileApproval: vi.fn(async () => "failed" as const),
    submitCancellation: vi.fn(async () => undefined),
    ...(sanitizeRetryParts ? { sanitizeRetryParts } : {}),
  });
}

async function cancelled(text: string) {
  const original = await repository.enqueueSharedQueuedTurn(owner, {
    chatId: collaborationIds.chat, scopeId: collaborationIds.scope, queuedTurnId: "qturn_slack_origin",
    clientRequestId: uuid(), requestingActorId: editor, acceptedAuthEpoch: 1, payloadHash: "a".repeat(64),
    expectedRevision: await revision(), parts: [{ type: "text" as const, text }], interactionMode: "default",
    permissionMode: "supervised", capabilitySnapshot, acceptedAt: now,
  });
  await commands().cancel({ ...base(), requestId: original.id, clientRequestId: uuid(), expectedRevision: await revision() });
  return original;
}

const stripExcerpt: SharedRetryPartsSanitizer = async ({ parts }) =>
  parts.map((part) => part.type === "text" ? { ...part, text: part.text.split(EXCERPT)[0]! } : part);

// Fault: the retry stores the excerpt, and the second retry copies it again from the first retry.
it("stores the producer's cleaned parts on every retry, and each retry follows the same root request", async () => {
  const original = await cancelled(SENDER + EXCERPT);
  const seen: Array<{ source: string; root: string; owner: string; scope: string }> = [];
  const sanitize = vi.fn<SharedRetryPartsSanitizer>(async (input) => {
    seen.push({ source: input.source.id, root: input.root.id, owner: input.owner.ownerId, scope: input.scopeId });
    // Reads go through the retry transaction: the locked source is visible there.
    const locked = await input.trx.selectFrom("chat_queued_turns").select("id").where("id", "=", input.source.id).executeTakeFirst();
    expect(locked?.id).toBe(input.source.id);
    return stripExcerpt(input);
  });
  const first = await commands(sanitize).retry({ ...base(), requestId: original.id, newRequestId: "qturn_slack_retry_1",
    clientRequestId: uuid(), expectedRevision: await revision() });
  expect(first.state).toBe("completed");
  expect(await storedParts("qturn_slack_retry_1")).toEqual([{ type: "text", text: SENDER }]);

  await commands().cancel({ ...base(), requestId: "qturn_slack_retry_1", clientRequestId: uuid(), expectedRevision: await revision() });
  await commands(sanitize).retry({ ...base(), requestId: "qturn_slack_retry_1", newRequestId: "qturn_slack_retry_2",
    clientRequestId: uuid(), expectedRevision: await revision() });
  expect(await storedParts("qturn_slack_retry_2")).toEqual([{ type: "text", text: SENDER }]);
  expect(seen).toEqual([
    { source: original.id, root: original.id, owner: collaborationActors.owner, scope: collaborationIds.scope },
    { source: "qturn_slack_retry_1", root: original.id, owner: collaborationActors.owner, scope: collaborationIds.scope },
  ]);
});

// Fault: a failing provenance check is ignored and the unchecked parts are copied anyway.
it("fails the retry without a new request when the producer cannot check provenance", async () => {
  const original = await cancelled(SENDER + EXCERPT);
  const before = await revision();
  await expect(commands(async () => { throw new Error("receipt store unavailable"); }).retry({
    ...base(), requestId: original.id, newRequestId: "qturn_slack_retry_fail", clientRequestId: uuid(), expectedRevision: before,
  })).rejects.toMatchObject({ code: "unavailable" });
  expect(await fixture.db.selectFrom("chat_queued_turns").select("id").where("id", "=", "qturn_slack_retry_fail").executeTakeFirst()).toBeUndefined();
  expect(await revision()).toBe(before);
});

// Fault: a broken or foreign retry chain resolves to the wrong root receipt, or skips the provenance check.
it("refuses a retry whose parent belongs to another requester or scope", async () => {
  const original = await cancelled(SENDER + EXCERPT);
  const sanitize = vi.fn(stripExcerpt);
  await commands(sanitize).retry({ ...base(), requestId: original.id, newRequestId: "qturn_chain_1", clientRequestId: uuid(), expectedRevision: await revision() });
  await commands().cancel({ ...base(), requestId: "qturn_chain_1", clientRequestId: uuid(), expectedRevision: await revision() });
  const retryChain = async () => commands(sanitize).retry({ ...base(), requestId: "qturn_chain_1", newRequestId: `qturn_chain_${ids}`,
    clientRequestId: uuid(), expectedRevision: await revision() });
  await fixture.db.updateTable("chat_queued_turns").set({ requesting_actor_id: collaborationActors.owner }).where("id", "=", original.id).execute();
  await expect(retryChain()).rejects.toMatchObject({ code: "unavailable" });
  await fixture.db.updateTable("chat_queued_turns")
    .set({ requesting_actor_id: editor, collaboration_scope_id: "10000000-0000-4000-8000-0000000000ff" })
    .where("id", "=", original.id).execute();
  await expect(retryChain()).rejects.toMatchObject({ code: "unavailable" });
  // A deleted parent is not representable: retry_of_queued_turn_id is ON DELETE SET NULL, and every retry already
  // stores cleaned parts, so the child is safe to treat as its own root.
  expect(sanitize).toHaveBeenCalledTimes(1);
});

// Fault: Matrix-created requests lose their parts when no Slack producer is mounted.
it("keeps a Matrix-created request's parts when no producer is mounted", async () => {
  const original = await cancelled("Matrix request with an attachment note");
  await commands().retry({ ...base(), requestId: original.id, newRequestId: "qturn_plain_retry", clientRequestId: uuid(), expectedRevision: await revision() });
  expect(await storedParts("qturn_plain_retry")).toEqual([{ type: "text", text: "Matrix request with an attachment note" }]);
});

async function seedSharedChat(): Promise<void> {
  await fixture.db.insertInto("chats").values({
    id: collaborationIds.chat, owner_type: "personal", owner_id: collaborationActors.owner,
    create_request_id: "req_shared_retry_parts_chat", project_id: null, title: "Shared retry",
    lifecycle: "active", attention: "none", revision: 1, message_count: 0,
    collaboration: JSON.stringify({ scopeId: collaborationIds.scope, mode: "shared_ai", executionFenced: true }),
    user_state: null, shell_state: null, fork_provenance: null, last_message_preview: null,
    current_selection: JSON.stringify({ instanceId: "claude_shared", model: "claude-opus-4-6" }),
    bound_driver_kind: "claude_code", bound_instance_id: "claude_shared", bound_at_turn_id: "cturn_shared_retry_origin",
    created_at: now, updated_at: now,
  }).execute();
  await fixture.db.insertInto("collaboration_scopes").values({
    id: collaborationIds.scope, owner_type: "personal", owner_id: collaborationActors.owner,
    kind: "chat", resource_id: collaborationIds.chat, parent_scope_id: null, membership_mode: "direct",
    lifecycle: "shared", revision: 1, auth_epoch: 1, authority_runtime_id: collaborationIds.runtime,
    authority_generation: 1, execution_generation: 1, execution_eligibility: JSON.stringify(collaborationExecutionEligibility()),
    deleted_at: null, created_at: now, updated_at: now,
  }).execute();
  await fixture.db.insertInto("collaboration_members").values([
    { scope_id: collaborationIds.scope, actor_id: collaborationActors.owner, role: "owner" as const, status: "accepted" as const,
      invitation_id: null, invited_by: collaborationActors.owner, accepted_at: now, expires_at: null, revision: 1, joined_at: now, updated_at: now },
    { scope_id: collaborationIds.scope, actor_id: editor, role: "editor" as const, status: "accepted" as const,
      invitation_id: null, invited_by: collaborationActors.owner, accepted_at: now, expires_at: null, revision: 1, joined_at: now, updated_at: now },
  ]).execute();
}
