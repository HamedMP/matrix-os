import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { CollaborationCapabilityRepository } from "../../packages/gateway/src/collaboration/capability-repository.js";
import { CollaborationAuthority } from "../../packages/gateway/src/collaboration/authority.js";
import { CollaborationChatAdapter } from "../../packages/gateway/src/collaboration/chat-adapter.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { CollaborationDiscussionAdapter } from "../../packages/gateway/src/collaboration/discussion-adapter.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import {
  collaborationActors,
  collaborationIds,
  createCollaborationTestDatabase,
  type CollaborationTestDatabase,
  allowAllOrganizationPrecondition,
} from "./collaboration-test-support.js";

const now = "2026-09-07T12:00:00.000Z";
const requestId = "50000000-0000-4000-8000-000000000001";

describe("CollaborationChatAdapter discussion", () => {
  let fixture: CollaborationTestDatabase;
  let repository: CollaborationRepository;
  let authority: CollaborationAuthority;
  let adapter: CollaborationChatAdapter;
  let committedScopes: string[];

  beforeEach(async () => {
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await seedSharedChat(fixture);
    repository = new CollaborationRepository(fixture.db, { now: () => new Date(now) });
    authority = new CollaborationAuthority(repository, { now: () => new Date(now), organizationPrecondition: allowAllOrganizationPrecondition });
    committedScopes = [];
    adapter = new CollaborationChatAdapter({
      db: fixture.db,
      authority,
      now: () => new Date(now),
      resolveParticipant: async (actorId) => ({
        actorId,
        displayName: actorId === collaborationActors.editor ? "Ada Editor" : "Nima Owner",
      }),
      onCommitted: async (scopeId) => {
        committedScopes.push(scopeId);
      },
    });
  });

  afterEach(async () => {
    await fixture.destroy();
  });

  it("hides private assistant paths and credentials when a collaborator reads shared history", async () => {
    await fixture.db.insertInto("chat_messages").values({
      id: "msg_private_path", chat_id: collaborationIds.chat, seq: 1,
      role: "assistant", state: "committed", turn_id: null, run_id: null,
      parts: JSON.stringify([{ type: "text", text: "Open /home/ma" },
        { type: "text", text: "trix/home/private/report.txt ACCESS_TO" },
        { type: "text", text: "KEN=qa-fake-2058" }]),
      byte_count: 60, search_text: "Open", created_at: new Date(now),
    }).execute();
    const context = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    });
    const messages = await adapter.listMessages(context, { afterSequence: "0", limit: 10 });
    expect(messages[0]?.parts.map((part) => part.type === "text" ? part.text : "").join(""))
      .toBe("Open [redacted path] [redacted credential]");
    await fixture.db.updateTable("chats").set({
      last_message_preview: "Open /home/matrix/home/private/report.txt ACCESS_TOKEN=qa-fake-2058",
    }).where("id", "=", collaborationIds.chat).execute();
    expect((await adapter.getChat(context)).lastMessagePreview)
      .toBe("Open [redacted path] [redacted credential]");
    const stored = await fixture.db.selectFrom("chat_messages").select("parts")
      .where("id", "=", "msg_private_path").executeTakeFirstOrThrow();
    expect(JSON.stringify(stored.parts)).toContain("trix/home/private/report.txt");
  });

  it.each(["durable marker", "legacy summary request"])("keeps a published Chat owner-only when it has a %s", async source => {
    const { chat: chatId, scope: scopeId } = collaborationIds;
    const ownerId = collaborationActors.owner;
    const owner = { type: "personal" as const, ownerId };
    const grants = new CollaborationCapabilityRepository(fixture.db, { now: () => new Date(now), createId: randomUUID });
    const grantInput = { scopeId, actorId: ownerId, preset: "viewer" as const, policyVersion: "v1", payloadHash: "a".repeat(64) };
    const existing = await grants.createGrant({
      ...grantInput, audience: { kind: "organization" }, clientRequestId: randomUUID(), expectedRevision: 1,
    });
    const reader = await authority.authorize({ scopeId, actorId: collaborationActors.editor, action: "read" });
    const writer = await authority.authorize({ scopeId, actorId: collaborationActors.editor, action: "discuss" });
    await fixture.db.insertInto("chat_messages").values({
      id: "msg_slack_history_fixture", chat_id: chatId, seq: 1,
      role: "assistant", state: "committed", turn_id: null, run_id: null,
      parts: JSON.stringify([{ type: "text", text: "Harmless fixture result" }]),
      byte_count: 23, search_text: "Harmless fixture result", created_at: now,
    }).execute();
    if (source === "durable marker") {
      await fixture.db.updateTable("chats").set({ slack_private_source: true }).where("id", "=", chatId).execute();
    } else {
      await fixture.db.insertInto("chat_turns").values({
        id: "turn_slack_history_fixture", chat_id: chatId, client_request_id: `req_slack_summary_${"a".repeat(40)}`,
        base_message_seq: 0, input_message_id: "msg_slack_history_fixture", status: "completed", created_at: now, updated_at: now,
      }).execute();
    }
    await expect(adapter.listMessages(reader, { afterSequence: "0", limit: 10 })).rejects.toMatchObject({ code: "forbidden" });
    await expect(adapter.getChat(reader)).rejects.toMatchObject({ code: "forbidden" });
    await expect(adapter.appendDiscussion(writer, { clientRequestId: requestId, expectedRevision: "1", text: "Harmless note" }))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(new ChatRepository(fixture.db).getMessages(owner, chatId, { afterSeq: 0, limit: 10 }))
      .resolves.toMatchObject([{ parts: [{ type: "text", text: "Harmless fixture result" }] }]);
    await expect(grants.createGrant({
      ...grantInput, audience: { kind: "member", actorId: collaborationActors.outsider },
      clientRequestId: randomUUID(), expectedRevision: existing.scopeRevision,
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(repository.createInvitation({
      scopeId, actorId: ownerId, targetActorId: collaborationActors.outsider, role: "viewer",
      clientRequestId: randomUUID(), expectedRevision: existing.scopeRevision, payloadHash: "c".repeat(64),
      expiresAt: "2026-09-08T12:00:00.000Z",
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(grants.revokeGrant({
      scopeId, actorId: ownerId, clientRequestId: randomUUID(), payloadHash: "b".repeat(64),
      expectedRevision: existing.scopeRevision, grantId: existing.grantId, expectedGrantRevision: existing.grantRevision,
    })).resolves.toMatchObject({ state: "revoked" });
  });

  it("appends an attributed human discussion atomically without creating AI work", async () => {
    const context = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    const message = await adapter.appendDiscussion(context, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "Let’s discuss the release boundary.",
    });
    expect(message).toMatchObject({
      chatId: collaborationIds.chat,
      sequence: "1",
      purpose: "discussion",
      actor: { actorId: collaborationActors.editor, displayName: "Ada Editor" },
      text: "Let’s discuss the release boundary.",
    });

    const counts = await Promise.all([
      fixture.db.selectFrom("chat_turns").select(({ fn }) => fn.countAll<number>().as("count")).executeTakeFirstOrThrow(),
      fixture.db.selectFrom("chat_runs").select(({ fn }) => fn.countAll<number>().as("count")).executeTakeFirstOrThrow(),
      fixture.db.selectFrom("chat_queued_turns").select(({ fn }) => fn.countAll<number>().as("count")).executeTakeFirstOrThrow(),
    ]);
    expect(counts.map(({ count }) => Number(count))).toEqual([0, 0, 0]);
    expect(await fixture.db.selectFrom("collaboration_events").select(["event_type", "payload"]).execute())
      .toEqual([{ event_type: "chat.discussion_appended", payload: {} }]);
    expect(committedScopes).toEqual([collaborationIds.scope]);
  });

  it("replays one actor request exactly and scopes the same ID to that actor", async () => {
    const editor = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    const owner = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      action: "discuss",
    });
    const input = { clientRequestId: requestId, expectedRevision: "1", text: "First note" };
    const first = await adapter.appendDiscussion(editor, input);
    expect(await adapter.appendDiscussion(editor, input)).toEqual(first);
    expect(committedScopes).toEqual([collaborationIds.scope]);
    const ownerMessage = await adapter.appendDiscussion(owner, input);
    expect(ownerMessage.sequence).toBe("2");
    expect(await fixture.db.selectFrom("chat_messages").selectAll().execute()).toHaveLength(2);

    await expect(adapter.appendDiscussion(editor, { ...input, text: "Changed replay" }))
      .rejects.toMatchObject({ code: "conflict" });
  });

  it("keeps viewers read-only and rechecks revocation inside the write transaction", async () => {
    const viewer = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.viewer,
      action: "read",
    });
    await expect(adapter.appendDiscussion(viewer, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "Viewer write",
    })).rejects.toMatchObject({ code: "forbidden" });

    const editor = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    await fixture.db.updateTable("collaboration_members").set({ status: "revoked" })
      .where("scope_id", "=", collaborationIds.scope)
      .where("actor_id", "=", collaborationActors.editor).execute();
    await expect(adapter.appendDiscussion(editor, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "Stale editor write",
    })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("rejects member-local state writes from a context revoked before commit", async () => {
    const editor = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    });
    await fixture.db.updateTable("collaboration_members").set({ status: "revoked" })
      .where("scope_id", "=", collaborationIds.scope)
      .where("actor_id", "=", collaborationActors.editor).execute();
    await expect(adapter.updateUserState(editor, { pinned: true }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect(await repository.getChatUserState(collaborationIds.chat, collaborationActors.editor))
      .toMatchObject({ pinned: false });
  });

  it("validates read cursors against safe integers and canonical history inside the write transaction", async () => {
    const editor = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    });
    await expect(adapter.updateUserState(editor, { readThroughSeq: "9007199254740992" }))
      .rejects.toBeDefined();
    await expect(adapter.updateUserState(editor, { readThroughSeq: "1" }))
      .rejects.toBeDefined();
    expect(await fixture.db.selectFrom("chat_user_state").selectAll().execute()).toEqual([]);

    const writer = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    await adapter.appendDiscussion(writer, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "Read me",
    });
    await expect(adapter.updateUserState(editor, { readThroughSeq: "1" }))
      .resolves.toMatchObject({ readThroughSeq: "1" });
    await expect(adapter.updateUserState(editor, { readThroughSeq: "0" }))
      .resolves.toMatchObject({ readThroughSeq: "1" });
  });

  it("rechecks membership in the same transaction as canonical history reads", async () => {
    const staleContext = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    });
    const racingAdapter = new CollaborationChatAdapter({
      db: fixture.db,
      authority: {
        authorize: async () => {
          await fixture.db.updateTable("collaboration_members").set({ status: "revoked" })
            .where("scope_id", "=", collaborationIds.scope)
            .where("actor_id", "=", collaborationActors.editor)
            .execute();
          return staleContext;
        },
      },
      now: () => new Date(now),
      resolveParticipant: async (actorId) => ({ actorId, displayName: "Participant" }),
    });

    await expect(racingAdapter.listMessages(staleContext, { afterSequence: "0", limit: 50 }))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(racingAdapter.getChat(staleContext))
      .rejects.toMatchObject({ code: "forbidden" });
  });

  it("returns canonical history while making owner-home attachment destinations inert", async () => {
    await fixture.db.insertInto("chat_messages").values({
      id: "msg_historical",
      chat_id: collaborationIds.chat,
      seq: 1,
      role: "user",
      state: "committed",
      turn_id: null,
      run_id: null,
      actor_id: null,
      purpose: "ai_request",
      parts: JSON.stringify([{
        type: "attachment_reference",
        attachmentId: "attachment_private",
        kind: "file",
        label: "private.txt",
        ownerReference: "projects/private.txt",
      }]),
      byte_count: 100,
      search_text: "private.txt",
      created_at: now,
    }).execute();
    const reader = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.viewer,
      action: "read",
    });
    const history = await adapter.listMessages(reader, { afterSequence: "0", limit: 50 });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ actor: { displayName: "Unknown participant" } });
    expect(JSON.stringify(history)).not.toContain("projects/private.txt");
  });

  it("projects only canonical discussion through the scope discussion adapter", async () => {
    const writer = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    await adapter.appendDiscussion(writer, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "Visible only in discussion",
    });
    await fixture.db.insertInto("chat_messages").values({
      id: "msg_ai_request",
      chat_id: collaborationIds.chat,
      seq: 2,
      role: "user",
      state: "committed",
      turn_id: null,
      run_id: null,
      actor_id: collaborationActors.owner,
      purpose: "ai_request",
      parts: JSON.stringify([{ type: "text", text: "Ask the AI" }]),
      byte_count: 10,
      search_text: "Ask the AI",
      created_at: now,
    }).execute();
    const discussion = new CollaborationDiscussionAdapter({
      db: fixture.db,
      authority,
      chatAdapter: adapter,
      now: () => new Date(now),
      resolveParticipant: async (actorId) => ({ actorId, displayName: "Participant" }),
    });
    const reader = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.viewer,
      action: "read",
    });

    await expect(discussion.list(reader, { afterSequence: "0", limit: 50 })).resolves.toMatchObject({
      latestSequence: "1",
      messages: [{ sequence: "1", text: "Visible only in discussion" }],
    });
  });

  it("keeps discussion read state independent from ordinary Chat messages", async () => {
    await fixture.db.insertInto("chat_messages").values({
      id: "msg_ai_only",
      chat_id: collaborationIds.chat,
      seq: 1,
      role: "assistant",
      state: "committed",
      turn_id: null,
      run_id: null,
      actor_id: null,
      purpose: "assistant",
      parts: JSON.stringify([{ type: "text", text: "AI response" }]),
      byte_count: 20,
      search_text: "AI response",
      created_at: now,
    }).execute();
    await fixture.db.updateTable("chats").set({ message_count: 1 }).where("id", "=", collaborationIds.chat).execute();
    await fixture.db.insertInto("chat_user_state").values({
      chat_id: collaborationIds.chat,
      principal_id: collaborationActors.editor,
      read_through_seq: 1,
      pinned: false,
      muted: false,
      attention_acknowledged_at: null,
      last_opened_at: now,
      updated_at: now,
    }).execute();
    const discussion = new CollaborationDiscussionAdapter({
      db: fixture.db,
      authority,
      chatAdapter: adapter,
      now: () => new Date(now),
      resolveParticipant: async (actorId) => ({ actorId, displayName: "Participant" }),
    });
    const reader = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    });

    await expect(discussion.getUserState(reader)).resolves.toEqual({ readThroughSeq: "0" });
    await expect(discussion.updateUserState(reader, { readThroughSeq: "1" }))
      .rejects.toMatchObject({ code: "invalid_request" });

    const writer = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    await discussion.append(writer, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "Discussion note",
    });
    await expect(discussion.updateUserState(reader, { readThroughSeq: "2" }))
      .resolves.toMatchObject({ readThroughSeq: "2" });
    await expect(fixture.db.selectFrom("chat_user_state")
      .select("read_through_seq")
      .where("chat_id", "=", collaborationIds.chat)
      .where("principal_id", "=", collaborationActors.editor)
      .executeTakeFirstOrThrow()).resolves.toEqual({ read_through_seq: 1 });
    await expect(fixture.db.selectFrom("collaboration_discussion_user_state")
      .select("read_through_seq")
      .where("scope_id", "=", collaborationIds.scope)
      .where("actor_id", "=", collaborationActors.editor)
      .executeTakeFirstOrThrow()).resolves.toEqual({ read_through_seq: 2 });
  });

  it("keeps committed discussion and history available when participant lookup fails", async () => {
    const resilient = new CollaborationChatAdapter({
      db: fixture.db,
      authority,
      now: () => new Date(now),
      resolveParticipant: async () => { throw new Error("participant directory offline"); },
    });
    const writer = await authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "discuss",
    });
    await expect(resilient.appendDiscussion(writer, {
      clientRequestId: requestId,
      expectedRevision: "1",
      text: "The discussion must still commit.",
    })).resolves.toMatchObject({
      actor: { actorId: collaborationActors.editor, displayName: "Unknown participant" },
    });
    await expect(resilient.listMessages(writer, { afterSequence: "0", limit: 50 }))
      .resolves.toMatchObject([{
        actor: { actorId: collaborationActors.editor, displayName: "Unknown participant" },
      }]);
  });
});

async function seedSharedChat(fixture: CollaborationTestDatabase): Promise<void> {
  await fixture.db.insertInto("chats").values({
    id: collaborationIds.chat,
    owner_type: "personal",
    owner_id: collaborationActors.owner,
    create_request_id: "req_shared_chat",
    project_id: "project_private",
    title: "Release discussion",
    lifecycle: "active",
    attention: "none",
    revision: 1,
    collaboration: JSON.stringify({
      scopeId: collaborationIds.scope,
      mode: "discussion_only",
      executionFenced: true,
    }),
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
  await fixture.db.insertInto("collaboration_scopes").values({
    id: collaborationIds.scope,
    owner_type: "personal",
    owner_id: collaborationActors.owner,
    kind: "chat",
    organization_id: "org_matrix_team",
    resource_id: collaborationIds.chat,
    parent_scope_id: null,
    membership_mode: "direct",
    lifecycle: "shared",
    revision: 1,
    auth_epoch: 1,
    authority_runtime_id: collaborationIds.runtime,
    authority_generation: 1,
    execution_generation: null,
    execution_eligibility: null,
    deleted_at: null,
    created_at: now,
    updated_at: now,
  }).execute();
  await fixture.db.insertInto("collaboration_members").values([
    member(collaborationActors.owner, "owner"),
    member(collaborationActors.editor, "editor"),
    member(collaborationActors.viewer, "viewer"),
  ]).execute();
}

function member(actorId: string, role: "owner" | "editor" | "viewer") {
  return {
    scope_id: collaborationIds.scope,
    actor_id: actorId,
    role,
    status: "accepted" as const,
    invitation_id: null,
    invited_by: collaborationActors.owner,
    accepted_at: now,
    expires_at: null,
    revision: 1,
    joined_at: now,
    updated_at: now,
  };
}
