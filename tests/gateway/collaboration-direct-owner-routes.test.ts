import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { sql } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COLLABORATION_DIRECT_PROTOCOL_VERSION } from "@matrix-os/contracts";
import { bootstrapChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { CollaborationActorProofVerifier } from "../../packages/gateway/src/collaboration/actor-proof.js";
import { CollaborationCapabilityEvaluator } from "../../packages/gateway/src/collaboration/capability-evaluator.js";
import { CollaborationCapabilityRepository } from "../../packages/gateway/src/collaboration/capability-repository.js";
import { CollaborationAuthority } from "../../packages/gateway/src/collaboration/authority.js";
import { bootstrapCollaborationDatabase } from "../../packages/gateway/src/collaboration/database.js";
import { DirectReplayCache, DirectTicketVerifier } from "../../packages/gateway/src/collaboration/direct-auth.js";
import { requestSigningPayload, sha256Hex } from "../../packages/gateway/src/collaboration/direct-crypto.js";
import { DirectSessionService } from "../../packages/gateway/src/collaboration/direct-sessions.js";
import { OwnerRuntimeSessionService } from "../../packages/gateway/src/collaboration/owner-runtime-sessions.js";
import { createOrganizationPrecondition } from "../../packages/gateway/src/collaboration/organization-precondition.js";
import { CollaborationRepository } from "../../packages/gateway/src/collaboration/repository.js";
import { digestDeleteConditions } from "../../packages/gateway/src/collaboration/route-support.js";
import { createCollaborationRoutes, type CollaborationRouteOptions } from "../../packages/gateway/src/collaboration/routes.js";
import {
  ed25519PrivateKeyFromSeed, ed25519PublicKeyRaw, possessionPayload, proofKeyThumbprint,
  signEd25519, ticketSigningPayload,
} from "../../packages/platform/src/collaboration/ticket-crypto.js";
import { CollaborationProofSigner } from "../../packages/platform/src/collaboration/proof.js";
import { createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";

const now = new Date("2026-09-21T15:00:00.000Z");
const runtimeId = "vps:11111111-1111-4111-8111-111111111111";
const logicalRuntimeId = "vps-11111111-1111-4111-8111-111111111111";
const ownerId = "user_direct_owner_routes";
const memberId = "user_direct_owner_member";
const organizationId = "org_direct_owner_routes";
const scopeId = "10000000-0000-4000-8000-00000000b901";
const invitationId = "30000000-0000-4000-8000-00000000b901";
const platformKey = ed25519PrivateKeyFromSeed(Buffer.alloc(32, 17).toString("base64url"));
const proofKey = generateKeyPairSync("ed25519");
const proofPublicKey = ed25519PublicKeyRaw(proofKey.publicKey);

describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)("S18 direct owner route retirement", () => {
  let fixture: CollaborationTestDatabase;
  let directSessions: DirectSessionService;
  let ownerRuntimeSessions: OwnerRuntimeSessionService;
  let ownerRuntimeSessionId: string;
  let app: Hono;
  let sessionId: string;
  let proofSigner: CollaborationProofSigner;
  let whiteboardSchemaCreated = false;

  beforeEach(async () => {
    fixture = await createRealCollaborationTestDatabase();
    await bootstrapChatDatabase(fixture.db);
    await bootstrapCollaborationDatabase(fixture.db);
    await fixture.db.insertInto("collaboration_scopes").values({
      id: scopeId, owner_type: "personal", owner_id: ownerId, organization_id: organizationId,
      kind: "project", resource_id: "project_direct_owner", parent_scope_id: null,
      membership_mode: "direct", lifecycle: "shared", authority_runtime_id: runtimeId,
      authority_generation: 1, revision: 1, auth_epoch: 1, execution_generation: null,
      execution_eligibility: null, deleted_at: null, created_at: now, updated_at: now,
    }).execute();
    for (const [actorId, role, status] of [[ownerId, "owner", "accepted"], [memberId, "editor", "pending"]] as const) {
      await fixture.db.insertInto("collaboration_members").values({
        scope_id: scopeId, actor_id: actorId, role, status, organization_id: organizationId,
        invitation_id: status === "pending" ? invitationId : null, invited_by: ownerId,
        accepted_at: status === "accepted" ? now : null,
        expires_at: status === "pending" ? new Date(now.getTime() + 86_400_000) : null, revision: 1,
        joined_at: status === "accepted" ? now : null, updated_at: now, dispositioned_at: null,
      }).execute();
    }
    // The fixture pins `now` and writes invitation expiries relative to it, so the
    // repository has to read the same clock; on the real clock this suite expires
    // its own invitations a day after the pinned date and fails by calendar.
    const repository = new CollaborationRepository(fixture.db, { now: () => now });
    const precondition = createOrganizationPrecondition({
      source: { async assertMembership({ actorId }) { return actorId === ownerId || actorId === memberId
        ? { member: true, expiresAt: new Date(now.getTime() + 20_000).toISOString(), membershipEpoch: "1" } : { member: false }; } },
      now: () => now,
    });
    const capabilities = new CollaborationCapabilityRepository(fixture.db, { now: () => now, createId: randomUUID });
    const capabilityEvaluator = new CollaborationCapabilityEvaluator({ db: fixture.db, grants: capabilities, organizationPrecondition: precondition, now: () => now });
    const authority = new CollaborationAuthority(repository, { organizationPrecondition: precondition, now: () => now, capabilities });
    const ticketVerifier = new DirectTicketVerifier({
      runtimeId, platformKeys: () => [{ keyId: "platform-1", algorithm: "ed25519", publicKey: ed25519PublicKeyRaw(platformKey) }],
      controlFresh: () => true, allowedClientOrigins: ["https://app.matrix-os.com"],
      replay: new DirectReplayCache({ now: () => now }), now: () => now,
    });
    directSessions = new DirectSessionService({ verifier: ticketVerifier, authority, repository, now: () => now });
    ownerRuntimeSessions = new OwnerRuntimeSessionService({
      verifier: ticketVerifier, ownerId, runtimeId, organizationPrecondition: precondition, now: () => now,
      runtimeGeneration: () => 8,
    });
    const ownerTicket = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, ticketId: randomUUID(), nonce: randomUUID().replaceAll("-", ""),
      actorId: ownerId, organizationId, resource: { kind: "owner_runtime" }, purpose: "owner_runtime",
      runtime: { runtimeId: logicalRuntimeId, authorityGeneration: 8 }, proofKeyThumbprint: proofKeyThumbprint(proofPublicKey),
      maxActions: 100, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 30_000).toISOString(),
    };
    ownerRuntimeSessionId = (await ownerRuntimeSessions.create({
      clientRequestId: randomUUID(), signedTicket: { ticket: ownerTicket, keyId: "platform-1", signature: signEd25519(platformKey, ticketSigningPayload(ownerTicket)) },
      proofPublicKey, possession: signEd25519(proofKey.privateKey, possessionPayload({ ticketNonce: ownerTicket.nonce, purpose: "owner_runtime" })),
      clientOrigin: "https://app.matrix-os.com",
    })).id;
    sessionId = await createSession(ownerId);
    const verifier = new CollaborationActorProofVerifier({ runtimeId, keys: { "legacy-1": "x".repeat(32) }, now: () => now, authority });
    proofSigner = new CollaborationProofSigner({ activeKeyId: "legacy-1", keys: { "legacy-1": "x".repeat(32) }, now: () => now });
    app = new Hono();
    app.route("/", createCollaborationRoutes({
      runtimeId, repository, authority, verifier, directSessions, ownerRuntimeSessions, capabilities, capabilityEvaluator, now: () => now,
      executionPolicies: { resolve: async () => null },
      resolveParticipant: async (actorId: string) => ({ actorId, displayName: actorId }),
    } as unknown as CollaborationRouteOptions));
  });

  async function createSession(actorId: string, pendingGrantId?: string,
    resource: { scopeId: string; kind: "project" | "whiteboard"; generation: number } = { scopeId, kind: "project", generation: 1 },
  ): Promise<string> {
    const ticket = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, ticketId: randomUUID(), nonce: randomUUID().replaceAll("-", ""),
      actorId, organizationId,
      resource: { scopeId: resource.scopeId, kind: resource.kind, ...(pendingGrantId ? { pendingGrantId } : {}) },
      purpose: "direct_session",
      runtime: { runtimeId: logicalRuntimeId, authorityGeneration: resource.generation }, proofKeyThumbprint: proofKeyThumbprint(proofPublicKey),
      maxActions: 100, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 30_000).toISOString(),
    };
    const session = await directSessions.create({
      clientRequestId: randomUUID(), signedTicket: { ticket, keyId: "platform-1", signature: signEd25519(platformKey, ticketSigningPayload(ticket)) },
      proofPublicKey, possession: signEd25519(proofKey.privateKey, possessionPayload({ ticketNonce: ticket.nonce, purpose: "direct_session" })),
      clientOrigin: "https://app.matrix-os.com",
    });
    return session.id;
  }

  afterEach(async () => {
    await directSessions?.shutdown();
    await ownerRuntimeSessions?.shutdown();
    if (whiteboardSchemaCreated) {
      await sql`DROP SCHEMA whiteboard CASCADE`.execute(fixture.db);
      whiteboardSchemaCreated = false;
    }
    await fixture?.destroy();
  });

  function signedRequest(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, tamper = false): Promise<Response> {
    return signedRequestAs(sessionId, method, path, body, tamper);
  }

  function signedRequestAs(
    session: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, tamper = false,
    conditions?: { clientRequestId: string; expectedRevision: string; expectedMemberRevision: string },
  ): Promise<Response> {
    const sessionId = session;
    const url = new URL(path, "https://home.test");
    const bytes = body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body));
    const signature = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, sessionId, method, path: url.pathname, query: url.search.slice(1),
      bodyDigest: sha256Hex(bytes), conditionalHeadersDigest: conditions ? digestDeleteConditions(conditions) : sha256Hex(new Uint8Array()),
      nonce: randomUUID().replaceAll("-", ""), issuedAt: now.toISOString(),
    };
    const proof = signEd25519(proofKey.privateKey, requestSigningPayload(signature));
    return app.request(path, {
      method, headers: {
        "content-type": "application/json", "x-matrix-collaboration-session": sessionId,
        "x-matrix-collaboration-request": Buffer.from(JSON.stringify({ signature, proof: tamper ? "A".repeat(86) : proof })).toString("base64url"),
        ...(conditions ? {
          "x-matrix-client-request-id": conditions.clientRequestId,
          "x-matrix-expected-revision": conditions.expectedRevision,
          "x-matrix-expected-member-revision": conditions.expectedMemberRevision,
        } : {}),
      },
      ...(body === undefined ? {} : { body: new TextDecoder().decode(bytes) }),
    });
  }

  function ownerSignedRequest(method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
    const bytes = body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body));
    const signature = {
      protocolVersion: COLLABORATION_DIRECT_PROTOCOL_VERSION, sessionId: ownerRuntimeSessionId, method, path, query: "",
      bodyDigest: sha256Hex(bytes), conditionalHeadersDigest: sha256Hex(new Uint8Array()),
      nonce: randomUUID().replaceAll("-", ""), issuedAt: now.toISOString(),
    };
    return app.request(path, { method, headers: {
      "content-type": "application/json", "x-matrix-collaboration-owner-runtime": "1",
      "x-matrix-collaboration-session": ownerRuntimeSessionId,
      "x-matrix-collaboration-request": Buffer.from(JSON.stringify({ signature,
        proof: signEd25519(proofKey.privateKey, requestSigningPayload(signature)) })).toString("base64url"),
    }, ...(body === undefined ? {} : { body: new TextDecoder().decode(bytes) }) });
  }

  it("shares only the selected Whiteboard and its referenced assets with an accepted viewer", async () => {
    const board = randomUUID();
    const privateBoard = randomUUID();
    await sql`CREATE SCHEMA whiteboard`.execute(fixture.db);
    whiteboardSchemaCreated = true;
    await sql`CREATE TABLE whiteboard.scenes (id uuid PRIMARY KEY, name text, doc jsonb, revision jsonb,
      updated_at timestamptz DEFAULT now())`.execute(fixture.db);
    await sql`CREATE TABLE whiteboard.assets (board_id uuid, file_id text, data_url text, asset_key text UNIQUE)`.execute(fixture.db);
    const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDuYAAAAASUVORK5CYII=";
    const doc = { version: 2, elements: [{ id: "image", type: "image", fileId: "shared-image" }], background: "#ffffff" };
    await sql`INSERT INTO whiteboard.scenes VALUES (${board}, 'Planning', ${JSON.stringify(doc)}::jsonb, '{"token":"latest"}'),
      (${privateBoard}, 'Private', '{}', '{"token":"latest"}')`.execute(fixture.db);
    await sql`INSERT INTO whiteboard.assets VALUES (${board}, 'shared-image', ${image}),
      (${privateBoard}, 'private-image', ${image}), (${board}, 'orphan-image', ${image})`.execute(fixture.db);
    const setup = `/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/whiteboards`;
    const create = () => ownerSignedRequest("POST", setup, { organizationId, boardId: board });
    const created = await create();
    expect(created.status).toBe(201);
    const { scopeId: sharedScopeId } = await created.json() as { scopeId: string };
    await bootstrapCollaborationDatabase(fixture.db);
    expect(await (await create()).json()).toEqual({ scopeId: sharedScopeId });
    expect((await app.request(setup, { method: "POST", body: JSON.stringify({ organizationId, boardId: board }) })).status).toBe(401);

    const path = `/api/collaboration/scopes/${sharedScopeId}`;
    const authority = { scopeId: sharedScopeId, kind: "whiteboard", generation: 8 } as const;
    const ownerSession = await createSession(ownerId, undefined, authority);
    await expect(createSession(memberId, undefined, authority)).rejects.toThrow();
    const granted = await signedRequestAs(ownerSession, "POST", `${path}/grants`, {
      clientRequestId: randomUUID(), expectedRevision: "1", audience: { kind: "member", actorId: memberId }, preset: "viewer",
    });
    expect(granted.status).toBe(201);
    const { id: grantId } = await granted.json() as { id: string };
    const acceptanceSession = await createSession(memberId, grantId, authority);
    expect((await signedRequestAs(acceptanceSession, "POST", `${path}/grants/${grantId}/accept`, {})).status).toBe(200);
    const viewerSession = await createSession(memberId, undefined, authority);
    const memberRequest = (route: string) => signedRequestAs(viewerSession, "GET", `${path}${route}`);
    const visible = await memberRequest("/whiteboard");
    expect(visible.status).toBe(200);
    expect(await visible.json()).toEqual({ id: board, name: "Planning", doc, revision: "latest", canEdit: false });
    expect(await (await memberRequest("/whiteboard/assets/shared-image?revision=latest")).json()).toEqual({ dataUrl: image });
    for (const id of ["private-image", "orphan-image"]) {
      expect((await memberRequest(`/whiteboard/assets/${id}?revision=latest`)).status).toBe(404);
    }
    expect((await memberRequest("/whiteboard/assets/shared-image?revision=older")).status).toBe(409);
    expect((await signedRequest("GET", `${path}/whiteboard`)).status).toBe(403);
    const save = { id: board, expectedRevision: "latest", revision: "saved", scene: doc, files: [] };
    const edit = (session: string, input: unknown) => signedRequestAs(session, "POST", `${path}/whiteboard/edits`, { action: "save", input });
    expect((await edit(viewerSession, save)).status).toBe(401);
    expect((await edit(ownerSession, { ...save, id: privateBoard })).status).toBe(404);
    expect((await edit(ownerSession, save)).status).toBe(200);
    expect((await edit(ownerSession, save)).status).toBe(200);
    expect((await edit(ownerSession, { ...save, revision: "stale" })).status).toBe(409);
    expect(await (await memberRequest("/whiteboard")).json()).toMatchObject({ revision: "saved" });
    const changes = await fixture.db.selectFrom("collaboration_events").selectAll()
      .where("scope_id", "=", sharedScopeId).where("event_type", "=", "whiteboard.scene_changed").execute();
    expect(changes).toHaveLength(1);

    const draft = { ...save, revision: "staged", expectedRevision: "saved",
      scene: { ...doc, elements: [...doc.elements, { id: "note", type: "text", text: "a".repeat(110_000) }] } };
    const payload = Buffer.from(JSON.stringify(draft));
    const stageId = randomUUID();
    const begin = { action: "begin", stageId, size: payload.length, sha256: sha256Hex(payload) };
    const stage = (data: unknown) => signedRequestAs(ownerSession, "POST", `${path}/whiteboard/edits`, data);
    const earlierStage = randomUUID();
    expect((await stage({ ...begin, stageId: earlierStage })).status).toBe(200);
    expect((await stage(begin)).status).toBe(200);
    expect((await stage({ action: "finish", stageId: earlierStage })).status).toBe(409);
    expect((await stage({ action: "finish", stageId })).status).toBe(409);
    for (let offset = 0; offset < payload.length; offset += 48 * 1024) {
      const data = payload.subarray(offset, offset + 48 * 1024).toString("base64");
      expect((await stage({ action: "part", stageId, offset, data })).status).toBe(200);
      expect((await stage({ action: "part", stageId, offset, data })).status).toBe(200);
    }
    expect(await (await stage({ action: "finish", stageId })).json()).toEqual({ ok: true, revision: "staged" });
    expect(await (await stage({ action: "finish", stageId })).json()).toEqual({ ok: true, revision: "staged" });
    expect(await (await memberRequest("/whiteboard")).json()).toMatchObject({ revision: "staged" });
    expect((await edit(ownerSession, {
      ...save, expectedRevision: "staged", revision: "bad-image",
      scene: { ...doc, elements: [{ id: "image", type: "image", fileId: "invalid" }] },
      files: [{ id: "invalid", dataUrl: "data:image/png;base64,iVBORw0KGgo=" }],
    })).status).toBe(400);
    expect(await (await memberRequest("/whiteboard")).json()).toMatchObject({ revision: "staged" });

    const revisions = async () => {
      const [scope, grant] = await Promise.all([
        fixture.db.selectFrom("collaboration_scopes").select("revision").where("id", "=", sharedScopeId).executeTakeFirstOrThrow(),
        fixture.db.selectFrom("collaboration_grants").select("revision").where("id", "=", grantId).executeTakeFirstOrThrow(),
      ]);
      return { expectedRevision: String(scope.revision), expectedMemberRevision: String(grant.revision) };
    };
    const current = await revisions();
    expect((await signedRequestAs(ownerSession, "PATCH", `${path}/grants/${grantId}`, {
      clientRequestId: randomUUID(), expectedRevision: current.expectedRevision,
      expectedGrantRevision: current.expectedMemberRevision, preset: "contributor",
    })).status).toBe(200);
    const contributorSession = await createSession(memberId, undefined, authority);
    const competing = await Promise.all([
      edit(ownerSession, { ...save, expectedRevision: "staged", revision: "owner-edit" }),
      edit(contributorSession, { ...save, expectedRevision: "staged", revision: "member-edit" }),
    ]);
    expect(competing.map((response) => response.status).sort()).toEqual([200, 409]);
    expect((await signedRequestAs(ownerSession, "DELETE", `${path}/grants/${grantId}`, undefined, false, {
      clientRequestId: randomUUID(), ...await revisions(),
    })).status).toBe(200);
    expect((await signedRequestAs(contributorSession, "GET", `${path}/whiteboard`)).status).toBe(401);
    const winner = competing[0].ok ? "owner-edit" : "member-edit";
    expect((await signedRequestAs(contributorSession, "GET", `${path}/whiteboard/assets/shared-image?revision=${winner}`)).status).toBe(401);
  });

  it("keeps a private project owner on exact owner-runtime read, inventory and confirm paths", async () => {
    await fixture.db.updateTable("collaboration_scopes").set({ lifecycle: "private" }).where("id", "=", scopeId).execute();
    expect((await ownerSignedRequest("GET", `/api/collaboration/scopes/${scopeId}`)).status).toBe(200);
    expect((await ownerSignedRequest("GET", `/api/collaboration/scopes/${scopeId}/members`)).status).toBe(200);
    expect((await ownerSignedRequest("GET", `/api/collaboration/scopes/${scopeId}/project/inventory`)).status).toBe(503);
    expect((await ownerSignedRequest("POST", `/api/collaboration/scopes/${scopeId}/project/confirm`, {})).status).toBe(400);
    expect((await ownerSignedRequest("GET", `/api/collaboration/scopes/${randomUUID()}/project/inventory`)).status).toBe(404);
    await fixture.db.updateTable("collaboration_scopes").set({ authority_generation: 2 }).where("id", "=", scopeId).execute();
    // A project's independent authority generation can differ from the runtime registration.
    expect((await ownerSignedRequest("GET", `/api/collaboration/scopes/${scopeId}/project/inventory`)).status).toBe(503);
    await fixture.db.updateTable("collaboration_scopes").set({ authority_generation: 1, organization_id: "org_other" }).where("id", "=", scopeId).execute();
    expect((await ownerSignedRequest("GET", `/api/collaboration/scopes/${scopeId}/project/inventory`)).status).toBe(401);
  });

  it.each([
    ["GET", `/api/collaboration/scopes/${scopeId}/execution-policy`, undefined, 409],
    ["PUT", `/api/collaboration/scopes/${scopeId}/execution-policy`, {}, 409],
    ["GET", `/api/collaboration/scopes/${scopeId}/project/inventory`, undefined, 503],
    ["POST", `/api/collaboration/scopes/${scopeId}/project/confirm`, {}, 400],
    ["POST", `/api/collaboration/scopes/${scopeId}/lifecycle`, {}, 400],
    ["GET", `/api/collaboration/scopes/${scopeId}/operations/${randomUUID()}`, undefined, 404],
    ["GET", `/api/collaboration/scopes/${scopeId}/exports/${randomUUID()}`, undefined, 404],
    ["GET", `/api/collaboration/invitations/${invitationId}`, undefined, 200],
    ["POST", `/api/collaboration/invitations/${invitationId}/accept`, { clientRequestId: randomUUID(), expectedRevision: "1" }, 403],
    ["POST", `/api/collaboration/invitations/${invitationId}/decline`, { clientRequestId: randomUUID(), expectedRevision: "1" }, 403],
  ] as const)("uses a signed direct session for %s %s", async (method, path, body, expected) => {
    const response = await signedRequest(method, path, body);
    expect(response.status).toBe(expected);
  });

  it("rejects a forged direct signature and a valid legacy-only proof", async () => {
    const path = `/api/collaboration/scopes/${scopeId}/execution-policy`;
    expect((await signedRequest("GET", path, undefined, true)).status).toBe(401);
    const legacy = proofSigner.signHttp({ actorId: ownerId, ownerId, runtimeId, scopeId,
      method: "GET", path, query: "", body: new Uint8Array() });
    const response = await app.request(path, { headers: {
      "x-matrix-collaboration-proof": Buffer.from(JSON.stringify(legacy)).toString("base64url"),
    } });
    expect(response.status).toBe(401);
  });

  it("authenticates before looking up an invitation identifier", async () => {
    const known = await app.request(`/api/collaboration/invitations/${invitationId}`);
    const unknown = await app.request(`/api/collaboration/invitations/${randomUUID()}`);
    expect(known.status).toBe(401);
    expect(unknown.status).toBe(401);
  });

  it("lets an invited member accept through a signed direct session and checks the exact invitation", async () => {
    sessionId = await createSession(memberId);
    const response = await signedRequest("POST", `/api/collaboration/invitations/${invitationId}/accept`,
      { clientRequestId: randomUUID(), expectedRevision: "1" });
    expect(response.status).toBe(200);
    expect(await fixture.db.selectFrom("collaboration_members").select("status")
      .where("invitation_id", "=", invitationId).executeTakeFirst()).toMatchObject({ status: "accepted" });
  });

  it("admits an invited member's direct session and keeps accept-only grant sessions off the invitation routes", async () => {
    // A personally invited actor is recorded as `invited` in the platform user
    // index, so their ticket never carries pendingGrantId; only an
    // organization-wide grant recipient, who has no invitation at all, gets one.
    const inviteeSession = await createSession(memberId);
    expect((await signedRequestAs(inviteeSession, "GET", `/api/collaboration/invitations/${invitationId}`)).status).toBe(200);

    const grantId = randomUUID();
    await fixture.db.insertInto("collaboration_grants").values({
      id: grantId, scope_id: scopeId, organization_id: organizationId, audience_kind: "organization",
      audience_actor_id: null, preset: "contributor", state: "active", policy_version: 1,
      source_id: null, legacy_ceiling: null, expires_at: null, revision: 1,
      created_by: ownerId, created_at: now, updated_at: now, revoked_at: null,
    }).execute();
    const grantSession = await createSession(memberId, grantId);
    // The accept-only session reaches its own grant route, never the invitation routes.
    expect((await signedRequestAs(grantSession, "GET", `/api/collaboration/invitations/${invitationId}`)).status).toBe(401);

    const accepted = await signedRequestAs(inviteeSession, "POST", `/api/collaboration/invitations/${invitationId}/accept`,
      { clientRequestId: randomUUID(), expectedRevision: "1" });
    expect(accepted.status).toBe(200);
  });
});
