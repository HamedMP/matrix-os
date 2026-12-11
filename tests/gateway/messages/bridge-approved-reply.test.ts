import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { MessagingKyselyRepository } from "../../../packages/gateway/src/messages/repository.js";
import type { MessagingBridgeService } from "../../../packages/gateway/src/messages/bridge-service.js";
import { MessagingBridgeServiceError } from "../../../packages/gateway/src/messages/bridge-service.js";
import { createMessagingTestApp, linkTestAccount, now, ownerId } from "./helpers.js";

const roomId = "!portal:bridge.example.test";
type DeliverBody = { body: string; clientTxnId: string };

function bridge(deliver: MessagingBridgeService["deliver"]): MessagingBridgeService {
  return { ownerId, deliver } as unknown as MessagingBridgeService;
}

function sent(body: DeliverBody, eventId = "$delivered") {
  return { eventId, clientTxnId: body.clientTxnId, direction: "outgoing" as const, senderName: "You", kind: "text" as const, body: body.body, occurredAt: now, delivery: "sent" as const };
}

describe("approved 077 replies through the bridge", () => {
  let repository: MessagingKyselyRepository;

  beforeEach(async () => {
    const pglite = await KyselyPGlite.create();
    repository = new MessagingKyselyRepository(pglite.dialect);
    await repository.bootstrap();
  });

  afterEach(async () => {
    await repository.destroy();
  });

  /** A conversation in `room` with replies allowed and one draft awaiting approval. */
  async function draftIn(room = roomId, loginId = "wa_owner") {
    const account = await linkTestAccount(repository, { ownerId, loginId });
    await repository.upsertConversation({ ownerId, roomId: room, networkSlug: "whatsapp", accountId: account.id, displayName: "Sara" });
    const permission = await setReplies(room, 1, true);
    return repository.createReply({
      ownerId, roomId: room, source: "hermes", status: "approval_required", body: "Approved body",
      permissionRevision: permission.revision, clientTxnId: `txn_${loginId}`,
    });
  }

  function setReplies(room: string, baseRevision: number, enabled: boolean) {
    return repository.updatePermission({
      ownerId, roomId: room, baseRevision, readEnabled: true, replyEnabled: enabled, automationEnabled: false, mentionOnly: false, grantedBy: ownerId,
    });
  }

  async function approve(app: ReturnType<typeof createMessagingTestApp>, replyId: string, baseStatus = "approval_required") {
    const res = await app.request(`/api/messages/drafts/${replyId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseStatus }),
    });
    return { status: res.status, body: await res.json() };
  }

  it("delivers an approved reply with the reply id as the transaction id and records the event id", async () => {
    const draft = await draftIn();
    const deliver = vi.fn(async (_owner: string, _room: string, body: DeliverBody) => sent(body));
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    expect(await approve(app, draft.id)).toEqual({ status: 202, body: { replyId: draft.id, status: "sent", matrixEventId: "$delivered" } });
    expect(deliver).toHaveBeenCalledWith(ownerId, roomId, { body: "Approved body", clientTxnId: draft.id });
    await expect(repository.getReply({ ownerId, replyId: draft.id })).resolves.toMatchObject({ status: "sent", matrixEventId: "$delivered" });
  });

  it("marks the reply failed when delivery fails", async () => {
    const draft = await draftIn();
    const deliver = vi.fn(async () => {
      throw new MessagingBridgeServiceError("not_found");
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    expect(await approve(app, draft.id)).toEqual({ status: 202, body: { replyId: draft.id, status: "failed" } });
    await expect(repository.getReply({ ownerId, replyId: draft.id })).resolves.toMatchObject({ status: "failed", failureCode: "send_failed" });
  });

  it("leaves the reply sending when no bridge is configured", async () => {
    const draft = await draftIn();
    const app = createMessagingTestApp(repository, ownerId, { bridge: null });

    expect(await approve(app, draft.id)).toEqual({ status: 202, body: { replyId: draft.id, status: "sending" } });
  });

  it("never sends a reply whose permission was revoked before dispatch began", async () => {
    const draft = await draftIn();
    await repository.approveReply({ ownerId, replyId: draft.id, baseStatus: "approval_required" });
    // The revocation commits between approval and dispatch and cancels the approved reply.
    await setReplies(roomId, 2, false);
    const claim = await repository.claimReplyDispatch({ ownerId, replyId: draft.id });

    expect(claim).toMatchObject({ claimed: false, reply: { status: "cancelled", cancelReason: "permission_revoked" } });
  });

  it("records a reply sent, not cancelled, when the owner revokes permission while it is being delivered", async () => {
    const draft = await draftIn();
    let app!: ReturnType<typeof createMessagingTestApp>;
    const deliver = vi.fn(async (_owner: string, _room: string, body: DeliverBody) => {
      // The owner turns replies off while the homeserver request is already in flight.
      const revoked = await app.request(`/api/messages/conversations/${encodeURIComponent(roomId)}/permissions`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: 2, readEnabled: true, replyEnabled: false, automationEnabled: false, mentionOnly: false }),
      });
      expect(revoked.status).toBe(200);
      return sent(body);
    });
    app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    expect(await approve(app, draft.id)).toEqual({ status: 202, body: { replyId: draft.id, status: "sent", matrixEventId: "$delivered" } });
    await expect(repository.getReply({ ownerId, replyId: draft.id })).resolves.toMatchObject({ status: "sent", matrixEventId: "$delivered" });
    await expect(repository.getPermission({ ownerId }, roomId)).resolves.toMatchObject({ replyEnabled: false });
  });

  it("keeps a failed reply in drafts and sends it again with the same transaction id once approved again", async () => {
    const draft = await draftIn();
    let bridgeUp = false;
    const deliver = vi.fn(async (_owner: string, _room: string, body: DeliverBody) => {
      if (!bridgeUp) throw new MessagingBridgeServiceError("bridge_unavailable");
      return sent(body, "$retried");
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    // The bridge is down when the owner approves.
    expect(await approve(app, draft.id)).toEqual({ status: 202, body: { replyId: draft.id, status: "failed" } });
    const drafts = await (await app.request("/api/messages/drafts")).json() as { drafts: Array<{ replyId: string; status: string }> };
    expect(drafts.drafts).toEqual([expect.objectContaining({ replyId: draft.id, status: "failed" })]);

    // Once it is back, approving the failed reply again delivers it under the same transaction id.
    bridgeUp = true;
    expect(await approve(app, draft.id, "failed")).toEqual({ status: 202, body: { replyId: draft.id, status: "sent", matrixEventId: "$retried" } });
    expect(deliver.mock.calls.map((call) => call[2].clientTxnId)).toEqual([draft.id, draft.id]);
    await expect(repository.getReply({ ownerId, replyId: draft.id })).resolves.toMatchObject({ status: "sent", failureCode: undefined });
    expect((await approve(app, draft.id, "failed")).status).toBe(404);
  });

  it("lets the owner enable replies and deliver an approved draft in a room id without a server part", async () => {
    // Room versions 12+ (the deployed homeserver) mint room ids with no `:server` suffix.
    const serverless = "!Xh0vAq3c9V_7f-kZQe2rTnYbLmP4sWdUoJ1iGy5aE8";
    const account = await linkTestAccount(repository, { ownerId, loginId: "wa_v12" });
    await repository.upsertConversation({ ownerId, roomId: serverless, networkSlug: "whatsapp", accountId: account.id, displayName: "Sara" });
    const deliver = vi.fn(async (_owner: string, _room: string, body: DeliverBody) => sent(body, "$Fq1Zr0serverlessEventId"));
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    const enabled = await app.request(`/api/messages/conversations/${encodeURIComponent(serverless)}/permissions`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, readEnabled: true, replyEnabled: true, automationEnabled: false, mentionOnly: false }),
    });
    expect(enabled.status).toBe(200);
    const created = await repository.createReply({
      ownerId, roomId: serverless, source: "hermes", status: "approval_required", body: "On my way",
      permissionRevision: 2, clientTxnId: "txn_v12",
    });
    const drafts = await app.request(`/api/messages/drafts?roomId=${encodeURIComponent(serverless)}`);
    expect(drafts.status).toBe(200);
    expect(await approve(app, created.id)).toEqual({
      status: 202, body: { replyId: created.id, status: "sent", matrixEventId: "$Fq1Zr0serverlessEventId" },
    });
    expect(deliver).toHaveBeenCalledWith(ownerId, serverless, { body: "On my way", clientTxnId: created.id });
  });
});
