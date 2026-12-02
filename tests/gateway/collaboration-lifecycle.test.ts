import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CanonicalChatContentSchema } from "@matrix-os/contracts";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import type { ChatOutboxEvent } from "../../packages/gateway/src/chat/records.js";
import { bootstrapChatSharing, ChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import { CollaborationAuthority } from "../../packages/gateway/src/collaboration/authority.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import {
  collaborationActors,
  collaborationIds,
  createCollaborationTestDatabase,
  type CollaborationTestDatabase,
  allowAllOrganizationPrecondition,
} from "./collaboration-test-support.js";

const now = new Date("2026-09-07T12:00:00.000Z");

describe("Chat collaboration lifecycle", () => {
  let fixture: CollaborationTestDatabase;
  let repository: CollaborationRepository;
  let delivered: Array<{ event: ChatOutboxEvent }>;
  let shares: ChatSharing;
  let chatRepository: ChatRepository;

  beforeEach(async () => {
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapChatSharing(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await seed(fixture);
    chatRepository = new ChatRepository(fixture.db);
    delivered = [];
    chatRepository.registerOutboxSink((event) => delivered.push(event));
    repository = new CollaborationRepository(fixture.db, { now: () => now, chatRepository });
    shares = new ChatSharing(fixture.db);
  });

  afterEach(async () => fixture.destroy());

  it("archives and restores the scope and canonical Chat atomically", async () => {
    const archived = await repository.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "archive",
      clientRequestId: request(1),
      expectedRevision: 1,
      payloadHash: "a".repeat(64),
    });
    expect(archived).toMatchObject({ type: "archive", status: "completed", revision: "2" });
    expect(await repository.getScope(collaborationIds.scope)).toMatchObject({ lifecycle: "archived", revision: 2 });
    expect(await fixture.db.selectFrom("chats").select(["lifecycle", "revision"])
      .where("id", "=", collaborationIds.chat).executeTakeFirst()).toMatchObject({ lifecycle: "archived", revision: 2 });
    expect(CanonicalChatContentSchema.parse(delivered[0]?.event.payload.streamContent).record.chat)
      .toMatchObject({ lifecycle: "archived", revision: 2 });

    const restored = await repository.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "restore",
      clientRequestId: request(2),
      expectedRevision: 2,
      payloadHash: "b".repeat(64),
    });
    expect(restored).toMatchObject({ type: "restore", status: "completed", revision: "3" });
    expect(await repository.getScope(collaborationIds.scope)).toMatchObject({ lifecycle: "shared", revision: 3 });
    expect(delivered.map(({ event }) => event.eventType)).toEqual(["chat.updated", "chat.updated"]);
    expect(CanonicalChatContentSchema.parse(delivered[1]?.event.payload.streamContent).record.chat)
      .toMatchObject({ lifecycle: "active", revision: 3 });
  });

  it("cancels queued shared AI requests in the archive transaction", async () => {
    await fixture.db.insertInto("chat_queued_turns").values({
      id: "qturn_archive_pending", chat_id: collaborationIds.chat, client_request_id: "req_archive_pending",
      actor_request_id: "50000000-0000-4000-8000-000000000042", requesting_actor_id: collaborationActors.editor,
      collaboration_scope_id: collaborationIds.scope, accepted_seq: 1, payload_hash: "d".repeat(64),
      accepted_auth_epoch: 1, accepted_execution_generation: 1, accepted_execution_eligibility: null,
      retry_of_queued_turn_id: null, position: 1, status: "queued",
      parts: JSON.stringify([{ type: "text", text: "Pending" }]), driver_kind: "claude_code", instance_id: "claude_shared",
      selection: JSON.stringify({ instanceId: "claude_shared", model: "claude-opus-4-6" }),
      interaction_mode: "default", permission_mode: "supervised", execution_root: null, execution_root_fingerprint: null,
      capability_snapshot: JSON.stringify({}), claimed_turn_id: null, claimed_run_id: null, cancelled_at: null,
      created_at: now.toISOString(), updated_at: now.toISOString(),
    }).execute();
    await repository.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "archive",
      clientRequestId: request(9),
      expectedRevision: 1,
      payloadHash: "e".repeat(64),
    });
    expect(await fixture.db.selectFrom("chat_queued_turns").select(["status", "cancelled_at"])
      .where("id", "=", "qturn_archive_pending").executeTakeFirstOrThrow())
      .toMatchObject({ status: "cancelled", cancelled_at: expect.anything() });
  });

  it("exports only scope-owned content and necessary content-free metadata", async () => {
    const operation = await repository.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "export",
      clientRequestId: request(3),
      expectedRevision: 1,
      payloadHash: "c".repeat(64),
    });
    expect(operation).toMatchObject({ id: request(3), exportId: request(3), revision: "1" });
    expect(await repository.getLifecycleOperation(collaborationIds.scope, collaborationActors.owner, request(3)))
      .toEqual(operation);
    const exported = await repository.getScopeExport(collaborationIds.scope, collaborationActors.owner, request(3));
    expect(exported).toMatchObject({ scopeId: collaborationIds.scope, chat: { id: collaborationIds.chat } });
    const encoded = JSON.stringify(exported);
    expect(encoded).toContain("shared message");
    expect(encoded).not.toContain("projects/private-secret.txt");
    expect(encoded).not.toContain("private draft");
    expect(encoded).not.toContain("unrelated message");
    expect(encoded).not.toContain("user_state");
  });

  it("rejects an export whose encoded payload exceeds the aggregate byte cap", async () => {
    const chatRepository = new ChatRepository(fixture.db);
    const bounded = new CollaborationRepository(fixture.db, {
      now: () => now,
      chatRepository,
      maxExportBytes: 512,
    });
    await expect(bounded.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "export",
      clientRequestId: request(30),
      expectedRevision: 1,
      payloadHash: "e".repeat(64),
    })).rejects.toMatchObject({ code: "capacity" });
    expect(await fixture.db.selectFrom("collaboration_exports").select("id").execute()).toEqual([]);
    expect(await fixture.db.selectFrom("collaboration_operations").select("client_request_id").execute()).toEqual([]);
    expect(await fixture.db.selectFrom("collaboration_audit").select("action").execute()).toEqual([]);
  });

  it("soft-deletes authority, removes only the selected Chat, and retains content-free audit", async () => {
    const deleted = await repository.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "delete",
      clientRequestId: request(4),
      expectedRevision: 1,
      payloadHash: "d".repeat(64),
    });
    expect(deleted).toMatchObject({ type: "delete", status: "completed", revision: "2" });
    expect(await repository.getScope(collaborationIds.scope)).toBeNull();
    expect(await fixture.db.selectFrom("chats").select("id").where("id", "=", collaborationIds.chat).executeTakeFirst())
      .toBeUndefined();
    expect(await fixture.db.selectFrom("chats").select("id").where("id", "=", "chat_unrelated").executeTakeFirst())
      .toEqual({ id: "chat_unrelated" });
    expect(await fixture.db.selectFrom("collaboration_audit").select(["action", "actor_id"])
      .where("scope_id", "=", collaborationIds.scope).execute()).toEqual([
      { action: "scope.deleted", actor_id: collaborationActors.owner },
    ]);
    expect(await repository.getScopeExport(collaborationIds.scope, collaborationActors.owner, request(4))).toBeNull();
    expect(delivered.map(({ event }) => event.eventType)).toEqual(["chat.deleted"]);
    expect(delivered[0]?.event.payload).not.toHaveProperty("streamContent");
  });

  // Fault detected: archiving, restoring or deleting a shared project Chat skipped the project
  // board's hook, so its card stayed active, or kept pointing at a Chat that no longer existed.
  it("runs the project board hook inside archive, restore and delete", async () => {
    const calls: string[] = [];
    chatRepository.setProjectChatHook({
      async created() { calls.push("created"); },
      async updated(trx, owner, before, after) {
        const visible = await trx.selectFrom("chats").select("lifecycle").where("id", "=", after.id).executeTakeFirst();
        calls.push(`updated:${owner.type}:${before.lifecycle}->${after.lifecycle}:${visible?.lifecycle}`);
      },
      async deleted(trx, owner, chatId) {
        const visible = await trx.selectFrom("chats").select("id").where("id", "=", chatId).executeTakeFirst();
        calls.push(`deleted:${owner.type}:${visible?.id === chatId}`);
      },
    });
    const base = { scopeId: collaborationIds.scope, actorId: collaborationActors.owner };
    await repository.applyChatLifecycle({ ...base, type: "archive", clientRequestId: request(50), expectedRevision: 1, payloadHash: "a".repeat(64) });
    await repository.applyChatLifecycle({ ...base, type: "restore", clientRequestId: request(51), expectedRevision: 2, payloadHash: "b".repeat(64) });
    await repository.applyChatLifecycle({ ...base, type: "delete", clientRequestId: request(52), expectedRevision: 3, payloadHash: "c".repeat(64) });
    expect(calls).toEqual([
      "updated:personal:active->archived:archived",
      "updated:personal:archived->active:active",
      "deleted:personal:true",
    ]);
  });

  it("does not deliver a canonical lifecycle event when the surrounding transaction rolls back", async () => {
    await fixture.db.insertInto("chat_deletions").values({
      owner_type: "personal",
      owner_id: collaborationActors.owner,
      chat_id: "chat_unrelated",
      request_id: request(40),
      deleted_at: now.toISOString(),
    }).execute();
    await expect(repository.applyChatLifecycle({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      type: "delete",
      clientRequestId: request(40),
      expectedRevision: 1,
      payloadHash: "f".repeat(64),
    })).rejects.toMatchObject({ code: "conflict" });
    expect(delivered).toEqual([]);
    expect(await repository.getScope(collaborationIds.scope)).toMatchObject({ lifecycle: "shared", revision: 1 });
    expect(await fixture.db.selectFrom("chats").select("id").where("id", "=", collaborationIds.chat).executeTakeFirst())
      .toEqual({ id: collaborationIds.chat });
  });

  it("keeps frozen snapshot and live membership revocation independent", async () => {
    const firstSnapshot = await shares.create(
      { type: "personal", ownerId: collaborationActors.owner },
      collaborationIds.chat,
      1,
    );
    await shares.revoke(
      { type: "personal", ownerId: collaborationActors.owner },
      collaborationIds.chat,
      firstSnapshot.id,
    );
    const authority = new CollaborationAuthority(repository, { now: () => now, organizationPrecondition: allowAllOrganizationPrecondition });
    await expect(authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    })).resolves.toMatchObject({ role: "editor" });

    const secondSnapshot = await shares.create(
      { type: "personal", ownerId: collaborationActors.owner },
      collaborationIds.chat,
      1,
    );
    await repository.revokeMember({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.owner,
      targetActorId: collaborationActors.editor,
      clientRequestId: request(5),
      expectedRevision: 1,
      expectedMemberRevision: 1,
      payloadHash: "e".repeat(64),
    });
    expect(await shares.read(secondSnapshot.token)).toMatchObject({ title: "Shared Chat" });
    await expect(authority.authorize({
      scopeId: collaborationIds.scope,
      actorId: collaborationActors.editor,
      action: "read",
    })).rejects.toMatchObject({ code: "not_found" });
  });
});

function request(index: number): string {
  return `50000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

async function seed(fixture: CollaborationTestDatabase): Promise<void> {
  const chat = (id: string, title: string, userState: unknown) => ({
    id,
    owner_type: "personal" as const,
    owner_id: collaborationActors.owner,
    create_request_id: `create_${id}`,
    project_id: null,
    title,
    lifecycle: "active" as const,
    attention: "none" as const,
    revision: 1,
    collaboration: id === collaborationIds.chat
      ? JSON.stringify({
          scopeId: collaborationIds.scope,
          mode: "discussion_only",
          executionFenced: true,
        })
      : null,
    user_state: userState,
    shell_state: null,
    fork_provenance: null,
    last_message_preview: null,
    current_selection: null,
    bound_driver_kind: null,
    bound_instance_id: null,
    bound_at_turn_id: null,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  });
  await fixture.db.insertInto("chats").values([
    chat(collaborationIds.chat, "Shared Chat", { readThroughSeq: 0, pinned: false, muted: false }),
    chat("chat_unrelated", "Unrelated", null),
  ]).execute();
  await fixture.db.insertInto("chat_messages").values([
    {
      id: "msg_shared", chat_id: collaborationIds.chat, seq: 1, role: "user", state: "committed",
      turn_id: null, run_id: null, actor_id: collaborationActors.editor, purpose: "discussion",
      parts: JSON.stringify([
        { type: "text", text: "shared message" },
        { type: "attachment_reference", attachmentId: "att_shared", kind: "file", label: "shared message", ownerReference: "projects/private-secret.txt" },
      ]),
      byte_count: 200, search_text: "shared message", created_at: now.toISOString(),
    },
    {
      id: "msg_unrelated", chat_id: "chat_unrelated", seq: 1, role: "user", state: "committed",
      turn_id: null, run_id: null, actor_id: collaborationActors.owner, purpose: "ai_request",
      parts: JSON.stringify([{ type: "text", text: "unrelated message" }]),
      byte_count: 100, search_text: "unrelated message", created_at: now.toISOString(),
    },
  ]).execute();
  await fixture.db.insertInto("chat_attachments").values({
    id: "att_shared", chat_id: collaborationIds.chat, message_id: "msg_shared", kind: "file",
    label: "shared message", mime_type: "text/plain", size_bytes: 12,
    owner_reference: "projects/private-secret.txt", created_at: now.toISOString(),
  }).execute();
  await fixture.db.insertInto("chat_user_state").values({
    chat_id: collaborationIds.chat, principal_id: collaborationActors.editor, read_through_seq: 1,
    pinned: true, muted: false, attention_acknowledged_at: null, last_opened_at: now.toISOString(), updated_at: now.toISOString(),
  }).execute();
  await fixture.db.insertInto("collaboration_scopes").values({
    id: collaborationIds.scope, owner_type: "personal", owner_id: collaborationActors.owner,
    kind: "chat", resource_id: collaborationIds.chat, parent_scope_id: null, membership_mode: "direct",
    lifecycle: "shared", revision: 1, auth_epoch: 1, authority_runtime_id: collaborationIds.runtime,
    authority_generation: 1, execution_generation: null, execution_eligibility: null,
    created_at: now.toISOString(), updated_at: now.toISOString(), deleted_at: null,
  }).execute();
  await fixture.db.insertInto("collaboration_members").values([
    member(collaborationActors.owner, "owner"), member(collaborationActors.editor, "editor"),
  ]).execute();
}

function member(actorId: string, role: "owner" | "editor") {
  return {
    scope_id: collaborationIds.scope, actor_id: actorId, role, status: "accepted" as const,
    invitation_id: null, invited_by: collaborationActors.owner, accepted_at: now.toISOString(), expires_at: null,
    revision: 1, joined_at: now.toISOString(), updated_at: now.toISOString(),
  };
}
