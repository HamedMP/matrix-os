import { afterEach, beforeEach, expect, it } from "vitest";
import { sql } from "kysely";
import { CollaborationAuthority } from "../../../packages/gateway/src/collaboration/authority.js";
import { CollaborationChatAdapter } from "../../../packages/gateway/src/collaboration/chat-adapter.js";
import { bootstrapCollaborationDatabase } from "../../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../../packages/gateway/src/collaboration/repository.js";
import { allowAllOrganizationPrecondition, collaborationActors, collaborationIds } from "../collaboration-test-support.js";
import { createWs5TestApp, seedChatMessages } from "./ws5-test-app.js";

const now = "2026-12-08T12:00:00.000Z";
const chatId = "chat_rewind_shared";
let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let ids: string[];
let repository: CollaborationRepository;
let adapter: CollaborationChatAdapter;
let authority: CollaborationAuthority;

beforeEach(async () => {
  h = await createWs5TestApp(collaborationActors.owner);
  await bootstrapCollaborationDatabase(h.fixture.db);
  await h.chats.create(h.owner(), { id: chatId, clientRequestId: "req_rewind_shared", title: "Launch plan" });
  ids = await seedChatMessages(h.fixture.db, chatId, 6);
  repository = new CollaborationRepository(h.fixture.db, { now: () => new Date(now), chatRepository: h.chats });
  authority = new CollaborationAuthority(repository, { now: () => new Date(now), organizationPrecondition: allowAllOrganizationPrecondition });
  adapter = new CollaborationChatAdapter({
    db: h.fixture.db, authority, now: () => new Date(now),
    resolveParticipant: async (actorId) => ({ actorId, displayName: actorId }),
  });
});
afterEach(async () => { await h?.destroy(); });

/** The owner rewinds through the second message with the real route, then the chat becomes a live shared scope. */
async function rewindThenShare() {
  const revision = (await h.chats.get(h.owner(), chatId))!.chat.revision;
  const response = await h.app.request(`/api/chats/${chatId}/rewind`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientRequestId: "req_rw_shared", baseRevision: revision, throughMessageId: ids[1] }),
  });
  expect(response.status).toBe(200);
  await h.fixture.db.updateTable("chats").set({
    collaboration: JSON.stringify({ scopeId: collaborationIds.scope, mode: "discussion_only", executionFenced: true }),
  }).where("id", "=", chatId).execute();
  await h.fixture.db.insertInto("collaboration_scopes").values({
    id: collaborationIds.scope, owner_type: "personal", owner_id: collaborationActors.owner, kind: "chat",
    organization_id: "org_matrix_team", resource_id: chatId, parent_scope_id: null, membership_mode: "direct",
    lifecycle: "shared", revision: 1, auth_epoch: 1, authority_runtime_id: collaborationIds.runtime,
    authority_generation: 1, execution_generation: null, execution_eligibility: null, deleted_at: null,
    created_at: now, updated_at: now,
  }).execute();
  await h.fixture.db.insertInto("collaboration_members").values(
    ([[collaborationActors.owner, "owner"], [collaborationActors.viewer, "viewer"]] as const).map(([actorId, role]) => ({
      scope_id: collaborationIds.scope, actor_id: actorId, role, status: "accepted" as const, invitation_id: null,
      invited_by: collaborationActors.owner, accepted_at: now, expires_at: null, revision: 1, joined_at: now, updated_at: now,
    })),
  ).execute();
}

async function insertMessage(seq: number, purpose: "discussion" | "ai_request", text: string, rewound: boolean) {
  await h.fixture.db.insertInto("chat_messages").values({
    id: `msg_extra_${seq}`, chat_id: chatId, seq, role: "user", state: "committed", turn_id: null, run_id: null,
    actor_id: collaborationActors.owner, purpose, parts: JSON.stringify([{ type: "text", text }]), byte_count: 40,
    search_text: text, created_at: now,
  }).execute();
  if (rewound) await sql`UPDATE chat_messages SET rewound_by = (SELECT id FROM chat_rewinds WHERE chat_id=${chatId}) WHERE id=${`msg_extra_${seq}`}`.execute(h.fixture.db);
}

const viewer = () => authority.authorize({ scopeId: collaborationIds.scope, actorId: collaborationActors.viewer, action: "read" });
const texts = (messages: Array<{ parts: Array<{ type: string; text?: string }> }>) => messages.map((m) => m.parts[0]?.text);

// Fault: a collaborator who joins after a rewind reads the hidden tail, or the hidden rows eat the page so later
// visible messages never arrive.
it("keeps rewound messages out of a collaborator's shared history, before pagination", async () => {
  await rewindThenShare();
  await insertMessage(7, "ai_request", "question after rewind", false);
  const context = await viewer();
  const page = await adapter.listMessages(context, { afterSequence: "0", limit: 3 });
  expect(texts(page)).toEqual(["question 1", "answer 2", "question after rewind"]);
  expect(JSON.stringify(await adapter.listMessages(context, { afterSequence: "2", limit: 100 }))).not.toContain("question 3");
});

// Fault: the discussion projection keeps serving a rewound discussion message, or advertises its sequence as the latest.
it("keeps rewound discussion out of the collaborator's discussion projection", async () => {
  await rewindThenShare();
  await insertMessage(7, "discussion", "secret aside", true);
  await insertMessage(8, "discussion", "visible aside", false);
  await insertMessage(9, "discussion", "second secret aside", true);
  const discussion = await adapter.listDiscussionMessages(await viewer(), { afterSequence: "0", limit: 50 });
  expect(discussion.messages.map((message) => message.text)).toEqual(["visible aside"]);
  expect(discussion.latestSequence).toBe("8");
});

// Fault: the shared-scope export copies rewound messages and the attachments that hang off them.
it("keeps rewound messages and their attachments out of the shared-scope export", async () => {
  await rewindThenShare();
  await h.fixture.db.insertInto("chat_attachments").values([ids[1]!, ids[4]!].map((messageId, index) => ({
    id: `att_rewind_${index}`, chat_id: chatId, message_id: messageId, kind: "file" as const,
    label: index === 0 ? "kept.txt" : "rewound-secret.txt", mime_type: null, size_bytes: null, owner_reference: null, created_at: now,
  }))).execute();
  const exportId = "72000000-0000-4000-8000-000000000001";
  await repository.applyChatLifecycle({
    scopeId: collaborationIds.scope, actorId: collaborationActors.owner, type: "export", clientRequestId: exportId,
    expectedRevision: 1, payloadHash: "a".repeat(64),
  });
  const exported = await repository.getScopeExport(collaborationIds.scope, collaborationActors.owner, exportId);
  expect(texts(exported!.chat!.messages as never)).toEqual(["question 1", "answer 2"]);
  expect(exported!.chat!.attachments.map((attachment) => attachment.label)).toEqual(["kept.txt"]);
  // Undo still restores everything: the rows were hidden, never deleted.
  const stored = await sql<{ count: string }>`SELECT count(*)::text AS count FROM chat_messages WHERE chat_id=${chatId}`.execute(h.fixture.db);
  expect(stored.rows[0]?.count).toBe("6");
});
