/**
 * Spec 2789 §19 (ENG-767), journey 100.5: the owner stops sharing a standalone Chat.
 *
 * User outcome: after "Stop sharing" every collaborator loses the Chat at once (reads, discussion,
 * AI requests and live streams), their Team entries are withdrawn, queued shared requests never run,
 * and the owner keeps the original Chat with its history and can use AI on it privately again.
 * Faults detected: a revoked collaborator still reading or streaming, a queued shared turn waking
 * later, the canonical Chat archived or emptied, the owner's private AI still fenced, a replay
 * re-running the stop, and a stop that commits over a concurrent access change.
 */
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollaborationScopeStopReceiptSchema } from "@matrix-os/contracts";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import type { ChatOutboxEvent } from "../../packages/gateway/src/chat/records.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { CollaborationActorProofVerifier } from "../../packages/gateway/src/collaboration/actor-proof.js";
import { CollaborationAuthority } from "../../packages/gateway/src/collaboration/authority.js";
import { CollaborationCapabilityEvaluator } from "../../packages/gateway/src/collaboration/capability-evaluator.js";
import { CollaborationCapabilityRepository } from "../../packages/gateway/src/collaboration/capability-repository.js";
import { CollaborationChatAdapter } from "../../packages/gateway/src/collaboration/chat-adapter.js";
import { CollaborationChatScopeService } from "../../packages/gateway/src/collaboration/chat-scope.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { CollaborationDiscussionAdapter } from "../../packages/gateway/src/collaboration/discussion-adapter.js";
import { CollaborationEventRegistry } from "../../packages/gateway/src/collaboration/events.js";
import type { OrganizationPrecondition } from "../../packages/gateway/src/collaboration/organization-precondition.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import { createCollaborationRoutes } from "../../packages/gateway/src/collaboration/routes.js";
import { CollaborationProofSigner } from "../../packages/platform/src/collaboration/proof.js";
import {
  collaborationActors,
  collaborationExecutionEligibility,
  collaborationIds,
  createCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

const now = new Date("2026-12-10T12:00:00.000Z");
const key = "0123456789abcdef0123456789abcdef";
const organizationId = "org_matrix_team";
const scopeId = collaborationIds.scope;
const chatId = collaborationIds.chat;
const stopPath = `/api/collaboration/scopes/${scopeId}/stop`;
const actors = {
  ...collaborationActors,
  organizationMember: "user_collaboration_org_member",
  invitee: "user_collaboration_invitee",
  pendingGrantee: "user_collaboration_pending_grantee",
} as const;
const grants = {
  viewerMember: "20000000-0000-4000-8000-000000000001",
  organization: "20000000-0000-4000-8000-000000000002",
  pendingMember: "20000000-0000-4000-8000-000000000003",
} as const;
const pendingInvitationId = "30000000-0000-4000-8000-000000000009";
const projectScopeId = "10000000-0000-4000-8000-000000000401";
const inheritedScopeId = "10000000-0000-4000-8000-000000000402";

function request(index: number): string {
  return `50000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

/** Fresh organization evidence with a membership epoch, so organization-grant activations authorize. */
const evidencePrecondition: OrganizationPrecondition = {
  async require() {
    return { expiresAt: "2999-01-01T00:00:00.000Z", membershipEpoch: "1" };
  },
  registerSource() {},
  describe: () => ({ source: "registered" }),
};

class RecordingSocket {
  readonly frames: Array<{ type: string; code?: string }> = [];
  closed: { code?: number; reason?: string } | null = null;
  send(value: string): void {
    if (this.closed) throw new Error("socket closed");
    this.frames.push(JSON.parse(value) as { type: string; code?: string });
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }
}

describe("owner stops sharing a standalone Chat", () => {
  let fixture: CollaborationTestDatabase;
  let app: Hono;
  let signer: CollaborationProofSigner;
  let nonce: number;
  let authority: CollaborationAuthority;
  let chatScope: CollaborationChatScopeService;
  let events: CollaborationEventRegistry;
  let delivered: ChatOutboxEvent[];
  let revokedNotifications: string[];

  beforeEach(async () => {
    fixture = await createCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await seed(fixture);
    const chatRepository = new ChatRepository(fixture.db);
    delivered = [];
    chatRepository.registerOutboxSink(({ event }) => delivered.push(event));
    const repository = new CollaborationRepository(fixture.db, { now: () => now, chatRepository });
    const capabilities = new CollaborationCapabilityRepository(fixture.db, {
      now: () => now,
      createId: () => "20000000-0000-4000-8000-0000000000ff",
    });
    authority = new CollaborationAuthority(repository, {
      now: () => now,
      organizationPrecondition: evidencePrecondition,
      capabilities,
    });
    chatScope = new CollaborationChatScopeService(fixture.db, {
      runtimeId: collaborationIds.runtime,
      preflightSecret: key,
      now: () => now,
      createScopeId: () => scopeId,
    });
    const resolveParticipant = async (actorId: string) => ({ actorId, displayName: "Organization member" });
    const chatAdapter = new CollaborationChatAdapter({ db: fixture.db, authority, resolveParticipant, now: () => now });
    const discussionAdapter = new CollaborationDiscussionAdapter({
      db: fixture.db, authority, chatAdapter, resolveParticipant, now: () => now,
    });
    events = new CollaborationEventRegistry({
      db: fixture.db,
      authorize: (id, actorId) => authority.authorize({ scopeId: id, actorId, action: "read" }),
      now: () => now,
      startTimers: false,
    });
    revokedNotifications = [];
    nonce = 0;
    signer = new CollaborationProofSigner({
      activeKeyId: "collaboration-key-1",
      keys: { "collaboration-key-1": key },
      now: () => now,
      createNonce: () => (++nonce).toString(16).padStart(32, "0"),
    });
    app = new Hono();
    app.use("*", authMiddleware("owner-gateway-token"));
    app.route("/", createCollaborationRoutes({
      runtimeId: collaborationIds.runtime,
      verifier: new CollaborationActorProofVerifier({
        runtimeId: collaborationIds.runtime,
        keys: { "collaboration-key-1": key },
        now: () => now,
        authority,
      }),
      authority,
      repository,
      chatScope,
      chatAdapter,
      discussionAdapter,
      // Authorization runs before any adapter call; a revoked actor never reaches it.
      chatExecutionAdapter: {} as never,
      capabilities,
      capabilityEvaluator: new CollaborationCapabilityEvaluator({
        db: fixture.db, grants: capabilities, organizationPrecondition: evidencePrecondition, now: () => now,
      }),
      resolveParticipant,
      resolveInvitationIdentifier: async () => { throw new Error("unused"); },
      onScopeCommitted: (id) => events.broadcastScope(id),
      onRevoked: (id, actorId) => {
        revokedNotifications.push(actorId);
        events.notifyRevoked(id, actorId);
      },
      now: () => now,
    }));
  });

  afterEach(async () => {
    events.shutdown();
    await fixture.destroy();
  });

  it("ends every collaborator's access and keeps the owner's Chat intact and private", async () => {
    // Collaborators have access through every path before the stop.
    for (const actorId of [actors.editor, actors.viewer, actors.organizationMember]) {
      await expect(authority.authorize({ scopeId, actorId, action: "read" })).resolves.toMatchObject({ scopeId });
    }
    await expect(authority.authorize({ scopeId, actorId: actors.editor, action: "request_ai" }))
      .resolves.toMatchObject({ role: "editor" });
    await expect(chatScope.assertPersonalExecutionAllowed({ type: "personal", ownerId: actors.owner }, chatId))
      .rejects.toMatchObject({ code: "shared_execution_disabled" });
    const sockets = new Map<string, RecordingSocket>();
    for (const actorId of [actors.editor, actors.viewer, actors.organizationMember]) {
      const socket = new RecordingSocket();
      sockets.set(actorId, socket);
      await events.open({ connectionId: `connection-${actorId}`, scopeId, actorId, authorityGeneration: 1, socket });
    }
    const messagesBefore = await countMessages(fixture);

    const response = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(1), expectedRevision: "1" },
    });

    expect(response.status).toBe(200);
    const receipt = CollaborationScopeStopReceiptSchema.parse(await response.json());
    expect(receipt).toEqual({
      scope: { id: scopeId, lifecycle: "private", revision: "2", authorityGeneration: "2" },
      stoppedAt: now.toISOString(),
      // Viewer member grant, organization grant, pending member grant and the legacy editor membership.
      revokedGrants: 4,
      revokedInvitations: 1,
      cancelledQueuedTurns: 1,
    });

    const scope = await fixture.db.selectFrom("collaboration_scopes").selectAll()
      .where("id", "=", scopeId).executeTakeFirstOrThrow();
    expect({
      lifecycle: scope.lifecycle, revision: Number(scope.revision), authEpoch: Number(scope.auth_epoch),
      generation: Number(scope.authority_generation), deletedAt: scope.deleted_at,
    }).toEqual({ lifecycle: "private", revision: 2, authEpoch: 2, generation: 2, deletedAt: null });
    expect((await fixture.db.selectFrom("collaboration_grants").select("state").execute()).map((row) => row.state))
      .toEqual(["revoked", "revoked", "revoked"]);
    expect(await fixture.db.selectFrom("collaboration_grant_activations").selectAll().execute()).toEqual([]);
    const members = await fixture.db.selectFrom("collaboration_members").select(["actor_id", "status"])
      .orderBy("actor_id").execute();
    expect(members).toEqual([
      { actor_id: actors.editor, status: "revoked" },
      { actor_id: actors.invitee, status: "revoked" },
      { actor_id: actors.owner, status: "accepted" },
    ]);
    expect(await fixture.db.selectFrom("chat_queued_turns").select(["id", "status"]).orderBy("id").execute()).toEqual([
      { id: "qturn_owner_private", status: "queued" },
      { id: "qturn_shared_pending", status: "cancelled" },
    ]);

    // The canonical Chat stays active with its history; only its sharing binding is gone.
    const chat = await fixture.db.selectFrom("chats").selectAll().where("id", "=", chatId).executeTakeFirstOrThrow();
    expect({ lifecycle: chat.lifecycle, title: chat.title, collaboration: chat.collaboration, revision: Number(chat.revision) })
      .toEqual({ lifecycle: "active", title: "Shared release notes", collaboration: null, revision: 2 });
    expect(await countMessages(fixture)).toBe(messagesBefore);
    await expect(chatScope.assertPersonalExecutionAllowed({ type: "personal", ownerId: actors.owner }, chatId))
      .resolves.toBeUndefined();
    expect(delivered.map((event) => [event.chatId, event.eventType, event.revision]))
      .toEqual([[chatId, "chat.updated", 2]]);

    // Content-free audit with counts, and one revoked directory event naming everyone who had an entry.
    expect(await fixture.db.selectFrom("collaboration_audit").select(["actor_id", "action", "reason_code", "revision"])
      .where("scope_id", "=", scopeId).execute()).toEqual([{
      actor_id: actors.owner, action: "scope.sharing_stopped",
      reason_code: "grants:4;invitations:1;queued:1", revision: 2,
    }]);
    const outbox = await fixture.db.selectFrom("collaboration_directory_outbox")
      .select(["discovery_state", "recipient_actor_ids", "authority_generation"]).execute();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ discovery_state: "revoked" });
    expect(Number(outbox[0]!.authority_generation)).toBe(2);
    expect(parseRecipients(outbox[0]!.recipient_actor_ids).map((entry) => entry.actorId).sort()).toEqual([
      actors.editor, actors.invitee, actors.organizationMember, actors.owner, actors.pendingGrantee, actors.viewer,
    ].sort());
    expect(parseRecipients(outbox[0]!.recipient_actor_ids))
      .toContainEqual({ actorId: actors.invitee, invitationId: pendingInvitationId });

    // Live collaborator streams were told and closed after the commit, and receive nothing more.
    for (const [actorId, socket] of sockets) {
      expect(socket.closed, actorId).toMatchObject({ code: 1008 });
      expect(socket.frames.at(-1), actorId).toMatchObject({ type: "unavailable", code: "revoked" });
    }
    expect(revokedNotifications.sort()).toEqual([
      actors.editor, actors.invitee, actors.organizationMember, actors.pendingGrantee, actors.viewer,
    ].sort());
    const framesAfterStop = [...sockets.values()].map((socket) => socket.frames.length);
    await events.broadcastScope(scopeId);
    expect([...sockets.values()].map((socket) => socket.frames.length)).toEqual(framesAfterStop);
    await expect(events.open({
      connectionId: "connection-editor-again", scopeId, actorId: actors.editor, authorityGeneration: 1,
      socket: new RecordingSocket(),
    })).rejects.toThrow();

    // Every collaborator request with the old access is refused with a generic not-found.
    const refused = [
      signedJson({ actorId: actors.editor, scopeId, method: "GET", path: `/api/collaboration/scopes/${scopeId}` }),
      signedJson({ actorId: actors.editor, scopeId, method: "GET", path: `/api/collaboration/scopes/${scopeId}/chat/messages` }),
      signedJson({ actorId: actors.viewer, scopeId, method: "GET", path: `/api/collaboration/scopes/${scopeId}/chat` }),
      signedJson({ actorId: actors.organizationMember, scopeId, method: "GET",
        path: `/api/collaboration/scopes/${scopeId}/discussion/messages` }),
      signedJson({ actorId: actors.editor, scopeId, method: "POST", path: `/api/collaboration/scopes/${scopeId}/discussion/messages`,
        body: { clientRequestId: request(30), expectedRevision: "2", text: "still here?" } }),
      signedJson({ actorId: actors.editor, scopeId, method: "POST", path: `/api/collaboration/scopes/${scopeId}/chat/requests`,
        body: { clientRequestId: request(31), expectedRevision: "2", text: "run it" } }),
    ];
    for (const result of await Promise.all(refused)) {
      expect(result.status).toBe(404);
      expect(await result.json()).toEqual({ error: "Collaboration unavailable", code: "not_found" });
    }
  });

  it("works while new Chat shares are unavailable", async () => {
    // This build admits no new standalone Chat shares; stopping an existing one must not depend on that switch.
    const create = await signedJson({
      actorId: actors.owner, method: "POST",
      path: `/api/collaboration/runtimes/${collaborationIds.runtime}/scopes`,
      body: { kind: "chat", resourceId: chatId, organizationId, clientRequestId: request(2),
        expectedRevision: "1", confirmationToken: "d".repeat(64) },
    });
    expect(create.status).toBe(403);
    const stopped = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(3), expectedRevision: "1" },
    });
    expect(stopped.status).toBe(200);
  });

  it("replays the same request and refuses a different one once the Chat is private", async () => {
    const body = { clientRequestId: request(4), expectedRevision: "1" };
    const first = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    const firstBody = await first.json();
    const replay = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    expect([first.status, replay.status]).toEqual([200, 200]);
    expect(await replay.json()).toEqual(firstBody);
    expect(await fixture.db.selectFrom("collaboration_audit").select("action").execute()).toHaveLength(1);
    expect(delivered).toHaveLength(1);

    const changedPayload = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(4), expectedRevision: "2" },
    });
    expect(changedPayload.status).toBe(409);
    expect(await changedPayload.json()).toEqual({ error: "Collaboration state changed", code: "conflict" });

    const second = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(5), expectedRevision: "2" },
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "Collaboration state changed", code: "not_shared" });
  });

  it("refuses a stale revision without changing anything", async () => {
    const response = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(6), expectedRevision: "0" },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Collaboration state changed", code: "stale_revision" });
    const scope = await fixture.db.selectFrom("collaboration_scopes").select(["lifecycle", "revision"])
      .where("id", "=", scopeId).executeTakeFirstOrThrow();
    expect({ lifecycle: scope.lifecycle, revision: Number(scope.revision) }).toEqual({ lifecycle: "shared", revision: 1 });
    expect((await fixture.db.selectFrom("collaboration_grants").select("state").where("id", "=", grants.viewerMember)
      .executeTakeFirstOrThrow()).state).toBe("active");
    await expect(authority.authorize({ scopeId, actorId: actors.editor, action: "read" })).resolves.toBeTruthy();
  });

  it("answers a collaborator 403, an outsider or unknown scope 404, and a project Chat 409 project_access", async () => {
    const body = { clientRequestId: request(7), expectedRevision: "1" };
    const editor = await signedJson({ actorId: actors.editor, scopeId, method: "POST", path: stopPath, body });
    expect(editor.status).toBe(403);
    const outsider = await signedJson({ actorId: actors.outsider, scopeId, method: "POST", path: stopPath, body });
    expect(outsider.status).toBe(404);
    expect(await outsider.json()).toEqual({ error: "Collaboration unavailable", code: "not_found" });
    const unknownScope = "10000000-0000-4000-8000-0000000000ee";
    const unknown = await signedJson({
      actorId: actors.owner, scopeId: unknownScope, method: "POST",
      path: `/api/collaboration/scopes/${unknownScope}/stop`, body,
    });
    expect(unknown.status).toBe(404);
    expect((await fixture.db.selectFrom("collaboration_scopes").select("lifecycle").where("id", "=", scopeId)
      .executeTakeFirstOrThrow()).lifecycle).toBe("shared");

    await seedProjectChat(fixture);
    for (const target of [inheritedScopeId, projectScopeId]) {
      const response = await signedJson({
        actorId: actors.owner, scopeId: target, method: "POST",
        path: `/api/collaboration/scopes/${target}/stop`, body: { clientRequestId: request(8), expectedRevision: "1" },
      });
      expect(response.status, target).toBe(409);
      expect(await response.json()).toEqual({ error: "Collaboration state changed", code: "project_access" });
    }
    expect((await fixture.db.selectFrom("collaboration_scopes").select("lifecycle").where("id", "=", inheritedScopeId)
      .executeTakeFirstOrThrow()).lifecycle).toBe("shared");
  });

  // Real interleavings are in collaboration-chat-scope-stop-postgres.test.ts: PGlite runs every
  // transaction on one SQL session, so concurrent requests here would share a transaction.
  it("orders a stop and a grant change by revision through the real routes", async () => {
    const grantPath = `/api/collaboration/scopes/${scopeId}/grants/${grants.viewerMember}`;
    const patched = await signedJson({ actorId: actors.owner, scopeId, method: "PATCH", path: grantPath,
      body: { clientRequestId: request(11), expectedRevision: "1", expectedGrantRevision: "1", preset: "contributor" } });
    expect(patched.status).toBe(200);
    const staleStop = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(12), expectedRevision: "1" } });
    expect(staleStop.status).toBe(409);
    expect(await staleStop.json()).toEqual({ error: "Collaboration state changed", code: "stale_revision" });

    const stopped = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(13), expectedRevision: "2" } });
    expect(stopped.status).toBe(200);
    const latePatch = await signedJson({ actorId: actors.owner, scopeId, method: "PATCH", path: grantPath,
      body: { clientRequestId: request(14), expectedRevision: "2", expectedGrantRevision: "2", preset: "viewer" } });
    // Grant management authorizes through the scope, which is no longer shared.
    expect(latePatch.status).toBe(503);
    expect(await latePatch.json()).toEqual({ error: "Collaboration unavailable", code: "unavailable" });
    expect((await fixture.db.selectFrom("collaboration_grants").select("state").where("id", "=", grants.viewerMember)
      .executeTakeFirstOrThrow()).state).toBe("revoked");
  });

  async function signedJson(input: {
    actorId: string;
    scopeId?: string;
    method: "GET" | "POST" | "PATCH";
    path: string;
    body?: unknown;
  }): Promise<Response> {
    const body = input.body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(input.body));
    const proof = signer.signHttp({
      actorId: input.actorId,
      ownerId: actors.owner,
      runtimeId: collaborationIds.runtime,
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
      method: input.method,
      path: input.path,
      query: "",
      body,
    });
    return app.request(input.path, {
      method: input.method,
      headers: {
        "content-type": "application/json",
        "x-matrix-collaboration-proof": Buffer.from(JSON.stringify(proof)).toString("base64url"),
      },
      ...(input.body === undefined ? {} : { body: new TextDecoder().decode(body) }),
    });
  }
});

function parseRecipients(value: unknown): Array<{ actorId: string; invitationId?: string; grantId?: string }> {
  return (typeof value === "string" ? JSON.parse(value) : value) as Array<{ actorId: string; invitationId?: string }>;
}

async function countMessages(fixture: CollaborationTestDatabase): Promise<number> {
  const row = await fixture.db.selectFrom("chat_messages").select(({ fn }) => fn.countAll<string>().as("count"))
    .where("chat_id", "=", chatId).executeTakeFirstOrThrow();
  return Number(row.count);
}

function chatRow(id: string, title: string, collaboration: unknown, projectId: string | null) {
  return {
    id, owner_type: "personal" as const, owner_id: actors.owner, create_request_id: `create_${id}`,
    project_id: projectId, title, lifecycle: "active" as const, attention: "none" as const, revision: 1,
    collaboration: collaboration === null ? null : JSON.stringify(collaboration),
    user_state: null, shell_state: null, fork_provenance: null, last_message_preview: null,
    current_selection: null, bound_driver_kind: null, bound_instance_id: null, bound_at_turn_id: null,
    created_at: now.toISOString(), updated_at: now.toISOString(),
  };
}

function scopeRow(id: string, input: {
  kind: "chat" | "project"; resourceId: string; membershipMode: "direct" | "inherited"; parentScopeId: string | null;
}) {
  return {
    id, owner_type: "personal" as const, owner_id: actors.owner, organization_id: organizationId,
    kind: input.kind, resource_id: input.resourceId, parent_scope_id: input.parentScopeId,
    membership_mode: input.membershipMode, lifecycle: "shared" as const, revision: 1, auth_epoch: 1,
    authority_runtime_id: collaborationIds.runtime, authority_generation: 1,
    execution_generation: 1, execution_eligibility: JSON.stringify(collaborationExecutionEligibility()),
    created_at: now.toISOString(), updated_at: now.toISOString(), deleted_at: null,
  };
}

function memberRow(scope: string, actorId: string, role: "owner" | "editor", status: "accepted" | "pending",
  invitationId: string | null = null) {
  return {
    scope_id: scope, actor_id: actorId, role, status, organization_id: organizationId, invitation_id: invitationId,
    invited_by: actors.owner, accepted_at: status === "accepted" ? now.toISOString() : null,
    expires_at: status === "pending" ? "2999-01-01T00:00:00.000Z" : null,
    revision: 1, joined_at: status === "accepted" ? now.toISOString() : null, updated_at: now.toISOString(),
  };
}

function grantRow(id: string, audience: { kind: "organization" } | { kind: "member"; actorId: string },
  preset: "viewer" | "contributor", state: "pending" | "active") {
  return {
    id, scope_id: scopeId, organization_id: organizationId, audience_kind: audience.kind,
    audience_actor_id: audience.kind === "member" ? audience.actorId : null, preset, state,
    policy_version: "v1", source_id: null, legacy_ceiling: null, expires_at: null, revision: 1,
    created_by: actors.owner, created_at: now.toISOString(), updated_at: now.toISOString(), revoked_at: null,
  };
}

function queuedTurn(id: string, sharedScopeId: string | null, actorId: string) {
  return {
    id, chat_id: chatId, client_request_id: `req_${id}`, actor_request_id: request(id.length + 100),
    requesting_actor_id: actorId, collaboration_scope_id: sharedScopeId, accepted_seq: 1, payload_hash: "d".repeat(64),
    accepted_auth_epoch: 1, accepted_execution_generation: 1, accepted_execution_eligibility: null,
    retry_of_queued_turn_id: null, position: id.length, status: "queued" as const,
    parts: JSON.stringify([{ type: "text", text: "Pending" }]), driver_kind: "claude_code", instance_id: "claude_shared",
    selection: JSON.stringify({ instanceId: "claude_shared", model: "claude-opus-4-6" }),
    interaction_mode: "default", permission_mode: "supervised", execution_root: null, execution_root_fingerprint: null,
    capability_snapshot: JSON.stringify({}), claimed_turn_id: null, claimed_run_id: null, cancelled_at: null,
    created_at: now.toISOString(), updated_at: now.toISOString(),
  };
}

async function seed(fixture: CollaborationTestDatabase): Promise<void> {
  await fixture.db.insertInto("chats").values(chatRow(chatId, "Shared release notes", {
    scopeId, mode: "discussion_only", executionFenced: true, authorityGeneration: 1,
  }, null)).execute();
  await fixture.db.insertInto("chat_messages").values([1, 2].map((seq) => ({
    id: `msg_shared_${seq}`, chat_id: chatId, seq, role: "user" as const, state: "committed" as const,
    turn_id: null, run_id: null, actor_id: seq === 1 ? actors.owner : actors.editor, purpose: "discussion" as const,
    parts: JSON.stringify([{ type: "text", text: `message ${seq}` }]), byte_count: 40, search_text: `message ${seq}`,
    created_at: now.toISOString(),
  }))).execute();
  await fixture.db.insertInto("collaboration_scopes")
    .values(scopeRow(scopeId, { kind: "chat", resourceId: chatId, membershipMode: "direct", parentScopeId: null }))
    .execute();
  await fixture.db.insertInto("collaboration_members").values([
    memberRow(scopeId, actors.owner, "owner", "accepted"),
    memberRow(scopeId, actors.editor, "editor", "accepted"),
    memberRow(scopeId, actors.invitee, "editor", "pending", pendingInvitationId),
  ]).execute();
  await fixture.db.insertInto("collaboration_grants").values([
    grantRow(grants.viewerMember, { kind: "member", actorId: actors.viewer }, "viewer", "active"),
    grantRow(grants.organization, { kind: "organization" }, "viewer", "active"),
    grantRow(grants.pendingMember, { kind: "member", actorId: actors.pendingGrantee }, "contributor", "pending"),
  ]).execute();
  await fixture.db.insertInto("collaboration_grant_activations").values({
    grant_id: grants.organization, actor_id: actors.organizationMember, state: "active",
    decided_at: now.toISOString(), membership_evidence_epoch: "1",
  }).execute();
  await fixture.db.insertInto("chat_queued_turns").values([
    queuedTurn("qturn_shared_pending", scopeId, actors.editor),
    queuedTurn("qturn_owner_private", null, actors.owner),
  ]).execute();
}

async function seedProjectChat(fixture: CollaborationTestDatabase): Promise<void> {
  await fixture.db.insertInto("chats").values(chatRow("chat_project_member", "Project Chat", {
    scopeId: inheritedScopeId, mode: "discussion_only", executionFenced: true,
  }, "proj_alpha")).execute();
  await fixture.db.insertInto("collaboration_scopes").values([
    scopeRow(projectScopeId, { kind: "project", resourceId: "proj_alpha", membershipMode: "direct", parentScopeId: null }),
    scopeRow(inheritedScopeId, {
      kind: "chat", resourceId: "chat_project_member", membershipMode: "inherited", parentScopeId: projectScopeId,
    }),
  ]).execute();
  await fixture.db.insertInto("collaboration_members").values([
    memberRow(projectScopeId, actors.owner, "owner", "accepted"),
    memberRow(inheritedScopeId, actors.owner, "owner", "accepted"),
  ]).execute();
}
