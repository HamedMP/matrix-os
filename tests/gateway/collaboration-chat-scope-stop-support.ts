/**
 * Shared fixture for the spec 2789 §19 Stop sharing suites: a shared standalone Chat with every kind
 * of access (legacy member, pending invitation, member grants, an organization grant with an
 * activation), queued work, and the real collaboration routes over one PGlite database.
 */
import { Hono } from "hono";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import type { ChatOutboxEvent } from "../../packages/gateway/src/chat/records.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { CollaborationActorProofVerifier } from "../../packages/gateway/src/collaboration/actor-proof.js";
import { CollaborationAuthority } from "../../packages/gateway/src/collaboration/authority.js";
import { CollaborationAuthorizationError } from "../../packages/gateway/src/collaboration/authority-error.js";
import { CollaborationCapabilityEvaluator } from "../../packages/gateway/src/collaboration/capability-evaluator.js";
import { CollaborationCapabilityRepository } from "../../packages/gateway/src/collaboration/capability-repository.js";
import { CollaborationChatAdapter } from "../../packages/gateway/src/collaboration/chat-adapter.js";
import { CollaborationChatScopeService } from "../../packages/gateway/src/collaboration/chat-scope.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { CollaborationDiscussionAdapter } from "../../packages/gateway/src/collaboration/discussion-adapter.js";
import { CollaborationEventRegistry } from "../../packages/gateway/src/collaboration/events.js";
import type { OrganizationPrecondition } from "../../packages/gateway/src/collaboration/organization-precondition.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import { createCollaborationRoutes, type CollaborationRouteOptions } from "../../packages/gateway/src/collaboration/routes.js";
import { CollaborationProofSigner } from "../../packages/platform/src/collaboration/proof.js";
import {
  collaborationActors,
  collaborationExecutionEligibility,
  collaborationIds,
  createCollaborationTestDatabase,
  type CollaborationTestDatabase,
} from "./collaboration-test-support.js";

export const now = new Date("2026-12-10T12:00:00.000Z");
export const proofKey = "0123456789abcdef0123456789abcdef";
export const organizationId = "org_matrix_team";
export const scopeId = collaborationIds.scope;
export const chatId = collaborationIds.chat;
export const runtimeId = collaborationIds.runtime;
export const stopPath = `/api/collaboration/scopes/${scopeId}/stop`;
export const actors = {
  ...collaborationActors,
  organizationMember: "user_collaboration_org_member",
  invitee: "user_collaboration_invitee",
  pendingGrantee: "user_collaboration_pending_grantee",
  newcomer: "user_collaboration_newcomer",
} as const;
export const grants = {
  viewerMember: "20000000-0000-4000-8000-000000000001",
  organization: "20000000-0000-4000-8000-000000000002",
  pendingMember: "20000000-0000-4000-8000-000000000003",
} as const;
export const pendingInvitationId = "30000000-0000-4000-8000-000000000009";
export const projectScopeId = "10000000-0000-4000-8000-000000000401";
export const inheritedScopeId = "10000000-0000-4000-8000-000000000402";

export function request(index: number): string {
  return `50000000-0000-4000-8000-${index.toString().padStart(12, "0")}`;
}

/** Actors whose organization membership the platform has recorded as ended. */
export const membershipLapsed = new Set<string>();

/** Fresh organization evidence with a membership epoch, so organization-grant activations authorize. */
export const evidencePrecondition: OrganizationPrecondition = {
  async require({ actorId }) {
    if (membershipLapsed.has(actorId)) {
      throw new CollaborationAuthorizationError("not_found", "Current organization membership is required");
    }
    return { expiresAt: "2999-01-01T00:00:00.000Z", membershipEpoch: "1" };
  },
  registerSource() {},
  describe: () => ({ source: "registered" }),
};

export class RecordingSocket {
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

export interface StopHarness {
  fixture: CollaborationTestDatabase;
  app: Hono;
  authority: CollaborationAuthority;
  chatScope: CollaborationChatScopeService;
  chatRepository: ChatRepository;
  repository: CollaborationRepository;
  events: CollaborationEventRegistry;
  delivered: ChatOutboxEvent[];
  revokedNotifications: string[];
  signedJson(input: SignedJsonInput): Promise<Response>;
  close(): Promise<void>;
}

export interface SignedJsonInput {
  actorId: string;
  scopeId?: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  /** Stop takes the runtime-bound owner proof; set to sign a scope-bound proof instead. */
  scopeBoundProof?: boolean;
  runtimeId?: string;
}

export async function createStopHarness(input: {
  seed?: (fixture: CollaborationTestDatabase) => Promise<void>;
  routeOptions?: (deps: { fixture: CollaborationTestDatabase; chatRepository: ChatRepository }) =>
    Partial<CollaborationRouteOptions>;
} = {}): Promise<StopHarness> {
  const fixture = await createCollaborationTestDatabase();
  await bootstrapChatDatabase(fixture.db);
  await bootstrapCollaborationDatabase(fixture.db);
  await (input.seed ?? seedSharedChat)(fixture);
  const chatRepository = new ChatRepository(fixture.db);
  const delivered: ChatOutboxEvent[] = [];
  chatRepository.registerOutboxSink(({ event }) => delivered.push(event));
  const repository = new CollaborationRepository(fixture.db, { now: () => now, chatRepository });
  let grantSequence = 0;
  const capabilities = new CollaborationCapabilityRepository(fixture.db, {
    now: () => now,
    createId: () => `20000000-0000-4000-8000-0000000001${(++grantSequence).toString(16).padStart(2, "0")}`,
  });
  const authority = new CollaborationAuthority(repository, {
    now: () => now,
    organizationPrecondition: evidencePrecondition,
    capabilities,
  });
  const chatScope = new CollaborationChatScopeService(fixture.db, {
    runtimeId,
    preflightSecret: proofKey,
    now: () => now,
    createScopeId: () => scopeId,
  });
  const resolveParticipant = async (actorId: string) => ({ actorId, displayName: "Organization member" });
  const chatAdapter = new CollaborationChatAdapter({ db: fixture.db, authority, resolveParticipant, now: () => now });
  const discussionAdapter = new CollaborationDiscussionAdapter({
    db: fixture.db, authority, chatAdapter, resolveParticipant, now: () => now,
  });
  const events = new CollaborationEventRegistry({
    db: fixture.db,
    authorize: (id, actorId) => authority.authorize({ scopeId: id, actorId, action: "read" }),
    now: () => now,
    startTimers: false,
  });
  const revokedNotifications: string[] = [];
  let nonce = 0;
  const signer = new CollaborationProofSigner({
    activeKeyId: "collaboration-key-1",
    keys: { "collaboration-key-1": proofKey },
    now: () => now,
    createNonce: () => (++nonce).toString(16).padStart(32, "0"),
  });
  const app = new Hono();
  app.use("*", authMiddleware("owner-gateway-token"));
  app.route("/", createCollaborationRoutes({
    runtimeId,
    verifier: new CollaborationActorProofVerifier({
      runtimeId, keys: { "collaboration-key-1": proofKey }, now: () => now, authority,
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
    ...input.routeOptions?.({ fixture, chatRepository }),
  }));

  async function signedJson(request: SignedJsonInput): Promise<Response> {
    const body = request.body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(request.body));
    const proofScope = request.path.endsWith("/stop") && !request.scopeBoundProof ? undefined : request.scopeId;
    const proof = signer.signHttp({
      actorId: request.actorId,
      ownerId: actors.owner,
      runtimeId: request.runtimeId ?? runtimeId,
      ...(proofScope ? { scopeId: proofScope } : {}),
      method: request.method,
      path: request.path,
      query: "",
      body,
    });
    return app.request(request.path, {
      method: request.method,
      headers: {
        "content-type": "application/json",
        "x-matrix-collaboration-proof": Buffer.from(JSON.stringify(proof)).toString("base64url"),
      },
      ...(request.body === undefined ? {} : { body: new TextDecoder().decode(body) }),
    });
  }

  return {
    fixture, app, authority, chatScope, chatRepository, repository, events, delivered, revokedNotifications, signedJson,
    close: async () => {
      membershipLapsed.clear();
      events.shutdown();
      await fixture.destroy();
    },
  };
}

export function parseRecipients(value: unknown): Array<{ actorId: string; invitationId?: string; grantId?: string }> {
  return (typeof value === "string" ? JSON.parse(value) : value) as Array<{ actorId: string; invitationId?: string }>;
}

export async function countMessages(fixture: CollaborationTestDatabase): Promise<number> {
  const row = await fixture.db.selectFrom("chat_messages").select(({ fn }) => fn.countAll<string>().as("count"))
    .where("chat_id", "=", chatId).executeTakeFirstOrThrow();
  return Number(row.count);
}

export function chatRow(id: string, title: string, collaboration: unknown, projectId: string | null) {
  return {
    id, owner_type: "personal" as const, owner_id: actors.owner, create_request_id: `create_${id}`,
    project_id: projectId, title, lifecycle: "active" as const, attention: "none" as const, revision: 1,
    collaboration: collaboration === null ? null : JSON.stringify(collaboration),
    user_state: null, shell_state: null, fork_provenance: null, last_message_preview: null,
    current_selection: null, bound_driver_kind: null, bound_instance_id: null, bound_at_turn_id: null,
    created_at: now.toISOString(), updated_at: now.toISOString(),
  };
}

export function scopeRow(id: string, input: {
  kind: "chat" | "project"; resourceId: string; membershipMode: "direct" | "inherited"; parentScopeId: string | null;
}) {
  return {
    id, owner_type: "personal" as const, owner_id: actors.owner, organization_id: organizationId,
    kind: input.kind, resource_id: input.resourceId, parent_scope_id: input.parentScopeId,
    membership_mode: input.membershipMode, lifecycle: "shared" as const, revision: 1, auth_epoch: 1,
    authority_runtime_id: runtimeId, authority_generation: 1,
    execution_generation: 1, execution_eligibility: JSON.stringify(collaborationExecutionEligibility()),
    created_at: now.toISOString(), updated_at: now.toISOString(), deleted_at: null,
  };
}

export function memberRow(scope: string, actorId: string, role: "owner" | "editor", status: "accepted" | "pending",
  invitationId: string | null = null) {
  return {
    scope_id: scope, actor_id: actorId, role, status, organization_id: organizationId, invitation_id: invitationId,
    invited_by: actors.owner, accepted_at: status === "accepted" ? now.toISOString() : null,
    expires_at: status === "pending" ? "2999-01-01T00:00:00.000Z" : null,
    revision: 1, joined_at: status === "accepted" ? now.toISOString() : null, updated_at: now.toISOString(),
  };
}

export function grantRow(id: string, audience: { kind: "organization" } | { kind: "member"; actorId: string },
  preset: "viewer" | "contributor", state: "pending" | "active", scope: string = scopeId) {
  return {
    id, scope_id: scope, organization_id: organizationId, audience_kind: audience.kind,
    audience_actor_id: audience.kind === "member" ? audience.actorId : null, preset, state,
    policy_version: "v1", source_id: null, legacy_ceiling: null, expires_at: null, revision: 1,
    created_by: actors.owner, created_at: now.toISOString(), updated_at: now.toISOString(), revoked_at: null,
  };
}

export function queuedTurn(id: string, sharedScopeId: string | null, actorId: string,
  status: "queued" | "claimed" = "queued", claimedRunId: string | null = null, sequence = 1) {
  return {
    id, chat_id: chatId, client_request_id: `req_${id}`, actor_request_id: request(100 + sequence),
    requesting_actor_id: actorId, collaboration_scope_id: sharedScopeId, accepted_seq: sequence, payload_hash: "d".repeat(64),
    accepted_auth_epoch: 1, accepted_execution_generation: 1, accepted_execution_eligibility: null,
    retry_of_queued_turn_id: null, position: sequence, status,
    parts: JSON.stringify([{ type: "text", text: "Pending" }]), driver_kind: "claude_code", instance_id: "claude_shared",
    selection: JSON.stringify({ instanceId: "claude_shared", model: "claude-opus-4-6" }),
    interaction_mode: "default", permission_mode: "supervised", execution_root: null, execution_root_fingerprint: null,
    capability_snapshot: JSON.stringify({}), claimed_turn_id: null, claimed_run_id: claimedRunId, cancelled_at: null,
    created_at: now.toISOString(), updated_at: now.toISOString(),
  };
}

export async function seedSharedChat(fixture: CollaborationTestDatabase): Promise<void> {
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
    queuedTurn("qturn_shared_pending", scopeId, actors.editor, "queued", null, 1),
    queuedTurn("qturn_owner_private", null, actors.owner, "queued", null, 2),
  ]).execute();
}

export async function seedProjectChat(fixture: CollaborationTestDatabase): Promise<void> {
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
