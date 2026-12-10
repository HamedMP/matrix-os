import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import {
  CollaborationChatScopeError,
  CollaborationChatScopeService,
  createDiscussionOnlyChatExecutionGuard,
} from "../../packages/gateway/src/collaboration/chat-scope.js";
import {
  collaborationActors,
  collaborationExecutionEligibility,
  collaborationIds,
  createCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

const now = "2026-09-07T12:00:00.000Z";
const executionEligibility = collaborationExecutionEligibility();

describe("CollaborationChatScopeService", () => {
  let fixture: CollaborationTestDatabase;
  let service: CollaborationChatScopeService;
  let published: Array<{ ownerId: string; eventType: string; revision: number }>;
  let delivered: Array<{ ownerId: string; eventType: string; revision: number }>;
  let liveChatRepository: ChatRepository;

  beforeEach(async () => {
    published = [];
    delivered = [];
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await seedChat(fixture);
    liveChatRepository = new ChatRepository(fixture.db);
    liveChatRepository.registerOutboxSink(({ owner, event }) => { delivered.push({
      ownerId: owner.ownerId, eventType: event.eventType, revision: event.revision,
    }); });
    service = new CollaborationChatScopeService(fixture.db, {
      runtimeId: collaborationIds.runtime,
      preflightSecret: "0123456789abcdef0123456789abcdef",
      now: () => new Date(now),
      createScopeId: () => collaborationIds.scope,
      onChatShared: (ownerId, event) => {
        published.push({ ownerId, eventType: event.eventType, revision: event.revision });
        liveChatRepository.publishCommittedExternalOutbox({ type: "personal", ownerId }, event);
      },
    });
  });

  afterEach(async () => {
    await liveChatRepository.release();
    await fixture.destroy();
  });

  it("fails closed when a Chat contains company drive material without an audience policy", async () => {
    await fixture.db.insertInto("chat_messages").values({id:"msg_drive_reference",chat_id:collaborationIds.chat,seq:1,role:"user",state:"committed",purpose:"discussion",turn_id:null,run_id:null,actor_id:null,parts:[{type:"resource_reference",resource:{kind:"organization_drive",id:"00000000-0000-4000-8000-000000000001",label:"Company",drive:{kind:"drive",organizationId:"org_matrix_team",scopeId:"00000000-0000-4000-8000-000000000001"}}}],byte_count:400,search_text:"",created_at:now}).execute();
    const preflight=await service.preflight({ownerId:collaborationActors.owner,organizationId:"org_matrix_team",chatId:collaborationIds.chat});
    expect(preflight).toMatchObject({eligible:false,reason:"unsupported"});expect(preflight.confirmationToken).toBeUndefined();
  });

  it("rechecks drive material under the sharing lock after preflight", async () => {
    const preflight = await service.preflight({ownerId:collaborationActors.owner,organizationId:"org_matrix_team",chatId:collaborationIds.chat});
    expect(preflight.eligible).toBe(true);
    await fixture.db.insertInto("chat_messages").values({id:"msg_drive_reference",chat_id:collaborationIds.chat,seq:1,role:"user",state:"committed",purpose:"discussion",turn_id:null,run_id:null,actor_id:null,parts:[{type:"resource_reference",resource:{kind:"organization_drive",id:"00000000-0000-4000-8000-000000000001",label:"Company",drive:{kind:"drive",organizationId:"org_matrix_team",scopeId:"00000000-0000-4000-8000-000000000001"}}}],byte_count:400,search_text:"",created_at:now}).execute();
    await expect(service.shareChat({ownerId:collaborationActors.owner,organizationId:"org_matrix_team",chatId:collaborationIds.chat,
      clientRequestId:"50000000-0000-4000-8000-000000000010",payloadHash:"a".repeat(64),expectedChatRevision:0,
      confirmationToken:preflight.confirmationToken!})).rejects.toMatchObject({code:"conflict"});
    const chat = await fixture.db.selectFrom("chats").select("collaboration").where("id","=",collaborationIds.chat).executeTakeFirstOrThrow();
    expect(chat.collaboration).toBeNull();
    expect(await fixture.db.selectFrom("collaboration_scopes").select("id").execute()).toEqual([]);
  });

  it("preflights and atomically converts one whole Chat to discussion-only sharing", async () => {
    const preflight = await service.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
    });
    expect(preflight).toMatchObject({ eligible: true, chatRevision: 0 });

    const scope = await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    expect(scope).toMatchObject({
      id: collaborationIds.scope,
      resourceId: collaborationIds.chat,
      lifecycle: "shared",
      revision: 1,
      authEpoch: 1,
    });
    const chat = await fixture.db.selectFrom("chats").select(["collaboration", "revision"])
      .where("id", "=", collaborationIds.chat).executeTakeFirstOrThrow();
    expect(chat.collaboration).toMatchObject({
      scopeId: collaborationIds.scope,
      mode: "discussion_only",
      executionFenced: true,
    });
    expect(Number(chat.revision)).toBe(1);
    expect(await fixture.db.selectFrom("collaboration_directory_outbox")
      .select(["scope_id", "recipient_actor_ids", "discovery_state"])
      .execute()).toEqual([{
      scope_id: collaborationIds.scope,
      recipient_actor_ids: [{ actorId: collaborationActors.owner }],
      discovery_state: "accepted",
    }]);
    await expect(service.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
    })).resolves.toMatchObject({
      existingScopeId: collaborationIds.scope,
      existingLifecycle: "shared",
    });
  });

  it("atomically clears persisted credential reveal choices when converting to live collaboration", async () => {
    await seedActiveRun(fixture);
    await fixture.db.updateTable("chat_runs").set({ status: "completed", outcome: "completed", completed_at: now })
      .where("id", "=", "run_active").execute();
    await fixture.db.updateTable("chat_turns").set({ status: "completed" })
      .where("id", "=", "cturn_active").execute();
    await fixture.db.insertInto("chat_messages").values({
      id: "msg_private_secret", chat_id: collaborationIds.chat, seq: 2, role: "assistant",
      state: "committed", purpose: "assistant", turn_id: "cturn_active", run_id: "run_active", actor_id: null,
      parts: JSON.stringify([{ type: "text", text: "[redacted credential]" }]), byte_count: 36,
      search_text: "[redacted credential]", created_at: now,
    }).execute();
    await fixture.db.insertInto("chat_credentials").values({
      id: "cred_0123456789abcdef0123456789abcdef", chat_id: collaborationIds.chat,
      message_id: "msg_private_secret", run_id: "run_active", owner_id: collaborationActors.owner,
      safe_offset: 0, placeholder_length: "[redacted credential]".length, envelope: JSON.stringify({ version: 1 }),
      revealed: true, created_at: now,
    }).execute();
    const preflight = await service.preflight({ ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    expect(preflight.eligible).toBe(true);
    await service.shareChat({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team",
      chatId: collaborationIds.chat, clientRequestId: "50000000-0000-4000-8000-000000000011",
      payloadHash: "a".repeat(64), expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken! });
    const row = await fixture.db.selectFrom("chat_credentials").select("revealed")
      .where("chat_id", "=", collaborationIds.chat).executeTakeFirstOrThrow();
    expect(row.revealed).toBe(false);
    expect(published).toEqual([{ ownerId: collaborationActors.owner, eventType: "chat.updated", revision: 1 }]);
    expect(delivered).toEqual([{ ownerId: collaborationActors.owner, eventType: "chat.updated", revision: 1 }]);
    expect(await fixture.db.selectFrom("chat_outbox").select(["event_type", "revision"])
      .where("chat_id", "=", collaborationIds.chat).execute()).toEqual([{ event_type: "chat.updated", revision: 1 }]);
  });

  it("returns the existing logical scope for an idempotent retry without reusing preflight authority", async () => {
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    const first = await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    await expect(service.preflight({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
    })).resolves.toMatchObject({
      eligible: true,
      existingScopeId: first.id,
      existingLifecycle: "shared",
    });
    const repeated = await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: "expired-or-already-consumed-confirmation",
    });
    expect(repeated).toEqual(first);
    await expect(service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "b".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: "expired-or-already-consumed-confirmation",
    })).rejects.toMatchObject({ code: "conflict" });
  });

  describe("standalone org-bound Chat guards (spec 2789 §19 TS-03)", () => {
    const owner = collaborationActors.owner;
    const projectScopeId = "10000000-0000-4000-8000-000000000501";
    const inheritedScopeId = "10000000-0000-4000-8000-000000000502";
    const share = (confirmationToken: string, clientRequestId = "50000000-0000-4000-8000-000000000040") =>
      service.shareChat({ ownerId: owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat,
        clientRequestId, payloadHash: "a".repeat(64), expectedChatRevision: 0, confirmationToken });
    const preflight = () => service.preflight({ ownerId: owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    const scopes = () => fixture.db.selectFrom("collaboration_scopes")
      .select(["id", "membership_mode", "parent_scope_id", "lifecycle", "revision"]).orderBy("id").execute();

    async function seedInheritedChatScope(lifecycle: "private" | "shared"): Promise<void> {
      await insertScope(fixture, { id: projectScopeId, kind: "project", resourceId: "project_team", lifecycle: "shared" });
      // A private inherited binding starts at revision 0, the exact state shareChat would otherwise activate.
      await insertScope(fixture, { id: inheritedScopeId, kind: "chat", resourceId: collaborationIds.chat,
        parentScopeId: projectScopeId, lifecycle, revision: lifecycle === "private" ? 0 : 1 });
    }

    it("points a project-owned Chat to project access at preflight", async () => {
      await fixture.db.updateTable("chats").set({ project_id: "project_team" }).where("id", "=", collaborationIds.chat).execute();
      const result = await preflight();
      expect(result).toMatchObject({ eligible: false, reason: "project_access" });
      expect(result.confirmationToken).toBeUndefined();
    });

    it("refuses a Chat that joined a project after preflight, under the Chat row lock", async () => {
      const token = (await preflight()).confirmationToken!;
      // The Chat revision is unchanged, so only the locked project check can refuse it.
      await fixture.db.updateTable("chats").set({ project_id: "project_team" }).where("id", "=", collaborationIds.chat).execute();
      await expect(share(token)).rejects.toMatchObject({ code: "project_access" });
      expect(await scopes()).toEqual([]);
      const chat = await fixture.db.selectFrom("chats").select("collaboration").where("id", "=", collaborationIds.chat).executeTakeFirstOrThrow();
      expect(chat.collaboration).toBeNull();
    });

    it("refuses a Chat that already has an inherited scope at preflight", async () => {
      await seedInheritedChatScope("shared");
      const result = await preflight();
      expect(result).toMatchObject({ eligible: false, reason: "project_access" });
      expect(result.confirmationToken).toBeUndefined();
      expect(result.existingScopeId).toBeUndefined();
    });

    it("never returns an inherited scope as a standalone share after the insert conflicts", async () => {
      const token = (await preflight()).confirmationToken!;
      await seedInheritedChatScope("shared");
      await expect(share(token)).rejects.toMatchObject({ code: "project_access" });
      expect(await scopes()).toEqual([
        { id: projectScopeId, membership_mode: "direct", parent_scope_id: null, lifecycle: "shared", revision: 1 },
        { id: inheritedScopeId, membership_mode: "inherited", parent_scope_id: projectScopeId, lifecycle: "shared", revision: 1 },
      ]);
      expect(await fixture.db.selectFrom("collaboration_members").select("actor_id").execute()).toEqual([]);
      expect(await fixture.db.selectFrom("collaboration_operations").select("scope_id").execute()).toEqual([]);
      const chat = await fixture.db.selectFrom("chats").select("collaboration").where("id", "=", collaborationIds.chat).executeTakeFirstOrThrow();
      expect(chat.collaboration).toBeNull();
    });

    it("refuses to activate a private inherited scope as a standalone share", async () => {
      const token = (await preflight()).confirmationToken!;
      await seedInheritedChatScope("private");
      await expect(share(token)).rejects.toMatchObject({ code: "project_access" });
      expect((await scopes()).find((scope) => scope.id === inheritedScopeId))
        .toMatchObject({ membership_mode: "inherited", lifecycle: "private", revision: 0 });
      expect(await fixture.db.selectFrom("collaboration_members").select("actor_id").execute()).toEqual([]);
    });

    it("never replays a bound scope that has since become inherited", async () => {
      const token = (await preflight()).confirmationToken!;
      const shared = await share(token);
      await insertScope(fixture, { id: projectScopeId, kind: "project", resourceId: "project_team", lifecycle: "shared" });
      await fixture.db.updateTable("collaboration_scopes").set({ membership_mode: "inherited", parent_scope_id: projectScopeId })
        .where("id", "=", shared.id).execute();
      await expect(share("expired-or-already-consumed-confirmation")).rejects.toMatchObject({ code: "project_access" });
      await expect(share("expired-or-already-consumed-confirmation", "50000000-0000-4000-8000-000000000041"))
        .rejects.toMatchObject({ code: "project_access" });
    });
  });

  it("never reuses a Chat scope that is shared inside another organization", async () => {
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000030",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    const other = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_other_company", chatId: collaborationIds.chat });
    await expect(service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_other_company",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000031",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: other.confirmationToken!,
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_other_company",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000032",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    })).rejects.toBeInstanceOf(CollaborationChatScopeError);
    expect(await fixture.db.selectFrom("collaboration_scopes").select("organization_id").execute())
      .toEqual([{ organization_id: "org_matrix_team" }]);
  });

  it("refuses conversion while private execution is active and leaves it intact", async () => {
    await seedActiveRun(fixture);
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    expect(preflight).toEqual({ eligible: false, reason: "active_work", chatRevision: 0 });
    await expect(service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: "invalid",
    })).rejects.toBeInstanceOf(CollaborationChatScopeError);
    expect(await fixture.db.selectFrom("chat_runs").select("status").executeTakeFirstOrThrow())
      .toMatchObject({ status: "running" });
    expect(await fixture.db.selectFrom("collaboration_scopes").selectAll().execute()).toEqual([]);
  });

  it("does not treat a standalone Chat scope as a project or sibling grant", async () => {
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    expect(await fixture.db.selectFrom("collaboration_scopes").select([
      "kind", "resource_id", "parent_scope_id", "membership_mode",
    ]).execute()).toEqual([{
      kind: "chat",
      resource_id: collaborationIds.chat,
      parent_scope_id: null,
      membership_mode: "direct",
    }]);
  });

  it("builds an execution guard from canonical Chat state without rollout configuration", async () => {
    const guard = createDiscussionOnlyChatExecutionGuard(fixture.db);
    await expect(guard.assertPersonalExecutionAllowed(
      { type: "personal", ownerId: collaborationActors.owner },
      collaborationIds.chat,
    )).resolves.toBeUndefined();
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    await expect(guard.assertPersonalExecutionAllowed(
      { type: "personal", ownerId: collaborationActors.owner },
      collaborationIds.chat,
    )).rejects.toMatchObject({ code: "shared_execution_disabled" });
  });

  it("atomically reconciles the proven execution profile and generation for existing shared Chats", async () => {
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    await expect(service.reconcileExecutionEligibility({
      executionGeneration: 9,
      eligibility: executionEligibility,
    })).resolves.toEqual({ updated: 1 });
    const scope = await fixture.db.selectFrom("collaboration_scopes")
      .select(["execution_generation", "execution_eligibility", "revision"])
      .where("id", "=", collaborationIds.scope).executeTakeFirstOrThrow();
    expect(scope).toMatchObject({
      execution_generation: 9,
      execution_eligibility: executionEligibility,
      revision: 2,
    });
    expect(await fixture.db.selectFrom("collaboration_events").select("event_type")
      .where("scope_id", "=", collaborationIds.scope).orderBy("scope_seq").execute())
      .toEqual([
        { event_type: "scope.shared" },
        { event_type: "scope.execution_eligibility_changed" },
      ]);

    await expect(service.reconcileExecutionEligibility({
      executionGeneration: 9,
      eligibility: executionEligibility,
    })).resolves.toEqual({ updated: 0 });
  });

  it("atomically activates a new shared Chat with the cached runtime capability", async () => {
    await expect(service.reconcileExecutionEligibility({
      executionGeneration: 9,
      eligibility: executionEligibility,
    })).resolves.toEqual({ updated: 0 });

    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });

    await expect(fixture.db.selectFrom("collaboration_scopes")
      .select(["execution_generation", "execution_eligibility"])
      .where("id", "=", collaborationIds.scope).executeTakeFirstOrThrow())
      .resolves.toMatchObject({
        execution_generation: 9,
        execution_eligibility: executionEligibility,
      });
  });

  it("removes stored eligibility when the cached runtime capability is lost", async () => {
    const preflight = await service.preflight({ ownerId: collaborationActors.owner, organizationId: "org_matrix_team", chatId: collaborationIds.chat });
    await service.shareChat({
      ownerId: collaborationActors.owner,
      organizationId: "org_matrix_team",
      chatId: collaborationIds.chat,
      clientRequestId: "50000000-0000-4000-8000-000000000010",
      payloadHash: "a".repeat(64),
      expectedChatRevision: 0,
      confirmationToken: preflight.confirmationToken!,
    });
    await service.reconcileExecutionEligibility({
      executionGeneration: 9,
      eligibility: executionEligibility,
    });

    await expect(service.reconcileExecutionEligibility({
      executionGeneration: null,
      eligibility: null,
    })).resolves.toEqual({ updated: 1 });
    await expect(fixture.db.selectFrom("collaboration_scopes")
      .select(["execution_generation", "execution_eligibility"])
      .where("id", "=", collaborationIds.scope).executeTakeFirstOrThrow())
      .resolves.toMatchObject({ execution_generation: null, execution_eligibility: null });
    expect(await fixture.db.selectFrom("collaboration_events").select("event_type")
      .where("scope_id", "=", collaborationIds.scope).orderBy("scope_seq").execute())
      .toEqual([
        { event_type: "scope.shared" },
        { event_type: "scope.execution_eligibility_changed" },
        { event_type: "scope.execution_eligibility_changed" },
      ]);
  });
});

async function insertScope(fixture: CollaborationTestDatabase, input: {
  id: string;
  kind: "chat" | "project";
  resourceId: string;
  parentScopeId?: string;
  lifecycle: "private" | "shared";
  revision?: number;
}): Promise<void> {
  await fixture.db.insertInto("collaboration_scopes").values({
    id: input.id,
    owner_type: "personal",
    owner_id: collaborationActors.owner,
    organization_id: "org_matrix_team",
    kind: input.kind,
    resource_id: input.resourceId,
    parent_scope_id: input.parentScopeId ?? null,
    membership_mode: input.parentScopeId ? "inherited" : "direct",
    lifecycle: input.lifecycle,
    revision: input.revision ?? 1,
    auth_epoch: input.revision === 0 ? 0 : 1,
    authority_runtime_id: collaborationIds.runtime,
    authority_generation: 1,
    execution_generation: null,
    execution_eligibility: null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  }).execute();
}

/** A standalone Chat: only a Chat outside any project may take a direct scope (spec 2789 §19 TS-03). */
async function seedChat(fixture: CollaborationTestDatabase): Promise<void> {
  await fixture.db.insertInto("chats").values({
    id: collaborationIds.chat,
    owner_type: "personal",
    owner_id: collaborationActors.owner,
    create_request_id: "req_collaboration_chat",
    project_id: null,
    title: "Release discussion",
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
}

async function seedActiveRun(fixture: CollaborationTestDatabase): Promise<void> {
  await fixture.db.insertInto("chat_messages").values({
    id: "msg_active",
    chat_id: collaborationIds.chat,
    seq: 1,
    role: "user",
    state: "committed",
    turn_id: "cturn_active",
    run_id: null,
    actor_id: null,
    purpose: "ai_request",
    parts: JSON.stringify([{ type: "text", text: "private work" }]),
    byte_count: 12,
    search_text: "private work",
    created_at: now,
  }).execute();
  await fixture.db.insertInto("chat_turns").values({
    id: "cturn_active",
    chat_id: collaborationIds.chat,
    client_request_id: "req_active",
    base_message_seq: 0,
    input_message_id: "msg_active",
    status: "running",
    created_at: now,
    updated_at: now,
  }).execute();
  await fixture.db.insertInto("chat_runs").values({
    id: "run_active",
    chat_id: collaborationIds.chat,
    turn_id: "cturn_active",
    client_request_id: "req_run_active",
    attempt: 1,
    driver_kind: "codex",
    instance_id: "codex_default",
    selection: JSON.stringify({ instanceId: "codex_default", model: "gpt-5.6-sol" }),
    interaction_mode: "default",
    permission_mode: "supervised",
    execution_root: null,
    execution_root_fingerprint: null,
    status: "running",
    outcome: null,
    started_at: now,
    completed_at: null,
    history_boundary_seq: 0,
    capability_snapshot: JSON.stringify({}),
    created_at: now,
    updated_at: now,
  }).execute();
}
