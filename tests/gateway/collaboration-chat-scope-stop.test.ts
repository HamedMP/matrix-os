/**
 * Spec 2789 §19 (ENG-767), journey 100.5: the owner stops sharing a standalone Chat.
 *
 * User outcome: after "Stop sharing" every collaborator loses the Chat at once (reads, discussion,
 * AI requests and live streams), their Team entries are withdrawn, queued shared requests never run,
 * and the owner keeps the original Chat with its history and can use AI on it privately again.
 * Faults detected: a revoked collaborator still reading or streaming, a queued shared turn waking
 * later, the canonical Chat archived or emptied, the owner's private AI still fenced, a replay
 * re-running the stop, a stop accepted without the current owner-runtime proof, and a stop that
 * commits over a concurrent access change.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CollaborationScopeStopReceiptSchema } from "@matrix-os/contracts";
import { jsonb } from "../../packages/gateway/src/collaboration/repository-shared.js";
import {
  actors,
  chatId,
  countMessages,
  createStopHarness,
  grants,
  inheritedScopeId,
  membershipLapsed,
  now,
  organizationId,
  parseRecipients,
  pendingInvitationId,
  projectScopeId,
  RecordingSocket,
  request,
  runtimeId,
  scopeId,
  seedProjectChat,
  stopPath,
  type StopHarness,
} from "./collaboration-chat-scope-stop-support.js";

describe("owner stops sharing a standalone Chat", () => {
  let harness: StopHarness;
  const signedJson: StopHarness["signedJson"] = (input) => harness.signedJson(input);

  beforeEach(async () => {
    harness = await createStopHarness();
  });

  afterEach(async () => {
    await harness.close();
  });

  it("ends every collaborator's access and keeps the owner's Chat intact and private", async () => {
    const { fixture, authority, chatScope, events, delivered, revokedNotifications } = harness;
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
    expect([...revokedNotifications].sort()).toEqual([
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
    // The team_chat_shares reader is absent here (off); stopping an existing share must not depend on it.
    const create = await signedJson({
      actorId: actors.owner, method: "POST",
      path: `/api/collaboration/runtimes/${runtimeId}/scopes`,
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

  it("replays the original receipt and refuses any other request once stopped", async () => {
    const { fixture, delivered } = harness;
    const body = { clientRequestId: request(4), expectedRevision: "1" };
    const first = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    const firstBody = await first.json();
    const replay = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    expect([first.status, replay.status]).toEqual([200, 200]);
    expect(await replay.json()).toEqual(firstBody);
    expect(await fixture.db.selectFrom("collaboration_audit").select("action").execute()).toHaveLength(1);
    expect(delivered).toHaveLength(1);

    await fixture.db.updateTable("collaboration_operations").set({ result_ref: jsonb(firstBody) })
      .where("client_request_id", "=", body.clientRequestId).execute();
    const legacy = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toEqual(firstBody);
    expect(await fixture.db.selectFrom("collaboration_audit").select("action").execute()).toHaveLength(1);
    expect(delivered).toHaveLength(1);

    const changedPayload = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(4), expectedRevision: "2" },
    });
    expect(changedPayload.status).toBe(409);
    expect(await changedPayload.json()).toEqual({ error: "Collaboration state changed", code: "conflict" });

    // A different request id is refused even at the current private revision ("2").
    const second = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(5), expectedRevision: "2" },
    });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "Collaboration state changed", code: "already_stopped" });
    const stale = await signedJson({
      actorId: actors.owner, scopeId, method: "POST", path: stopPath,
      body: { clientRequestId: request(15), expectedRevision: "1" },
    });
    expect(await stale.json()).toEqual({ error: "Collaboration state changed", code: "already_stopped" });

    // The original receipt still answers after the scope revision moved on.
    await fixture.db.updateTable("collaboration_scopes").set({ revision: 7 }).where("id", "=", scopeId).execute();
    const late = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    expect(late.status).toBe(200);
    expect(await late.json()).toEqual(firstBody);
  });

  it("requires the current owner-runtime proof bound to the scope's runtime and organization", async () => {
    const body = { clientRequestId: request(16), expectedRevision: "1" };
    const scopeBound = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body,
      scopeBoundProof: true });
    expect(scopeBound.status).toBe(403);
    const otherRuntime = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body,
      runtimeId: "runtime_somewhere_else" });
    // The proof verifier binds the runtime: a proof for another runtime does not authenticate at all.
    expect(otherRuntime.status).toBe(401);
    membershipLapsed.add(actors.owner);
    const lapsed = await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body });
    expect(lapsed.status).toBe(404);
    expect(await lapsed.json()).toEqual({ error: "Collaboration unavailable", code: "not_found" });
    membershipLapsed.delete(actors.owner);
    expect((await harness.fixture.db.selectFrom("collaboration_scopes").select("lifecycle").where("id", "=", scopeId)
      .executeTakeFirstOrThrow()).lifecycle).toBe("shared");
    expect((await signedJson({ actorId: actors.owner, scopeId, method: "POST", path: stopPath, body })).status).toBe(200);
  });

  it("refuses a stale revision without changing anything", async () => {
    const { fixture, authority } = harness;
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
    const { fixture } = harness;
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
    const { fixture } = harness;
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
});
