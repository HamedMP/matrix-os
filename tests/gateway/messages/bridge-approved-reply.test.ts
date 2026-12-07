import { describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { MessagingKyselyRepository } from "../../../packages/gateway/src/messages/repository.js";
import type { MessagingBridgeService } from "../../../packages/gateway/src/messages/bridge-service.js";
import { MessagingBridgeServiceError } from "../../../packages/gateway/src/messages/bridge-service.js";
import { createMessagingTestApp, createRepositoryMock, linkTestAccount, now, ownerId } from "./helpers.js";

const replyId = "reply_0123456789abcdef0123456789abcdef";
const roomId = "!portal:bridge.example.test";

function reply(status: string, extra: Record<string, unknown> = {}) {
  return {
    id: replyId,
    ownerId,
    roomId,
    source: "hermes",
    status,
    body: "Approved body",
    permissionRevision: 2,
    clientTxnId: "txn_hermes",
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

/** The room still allows replies when the approved reply is delivered. */
function replyAllowed() {
  return vi.fn().mockResolvedValue({ ownerId, roomId, readEnabled: true, replyEnabled: true, automationEnabled: false, mentionOnly: true, revision: 2, createdAt: now, updatedAt: now });
}

function bridge(deliver: MessagingBridgeService["deliver"]): MessagingBridgeService {
  return { ownerId, deliver } as unknown as MessagingBridgeService;
}

async function approve(app: ReturnType<typeof createMessagingTestApp>, id = replyId) {
  const res = await app.request(`/api/messages/drafts/${id}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseStatus: "approval_required" }),
  });
  return { status: res.status, body: await res.json() };
}

describe("approved 077 replies through the bridge", () => {
  it("delivers an approved reply with the reply id as the transaction id and records the event id", async () => {
    const deliver = vi.fn(async () => ({
      eventId: "$delivered",
      clientTxnId: replyId,
      direction: "outgoing" as const,
      senderName: "You",
      kind: "text" as const,
      body: "Approved body",
      occurredAt: now,
      delivery: "sent" as const,
    }));
    const markReplySent = vi.fn().mockResolvedValue(reply("sent", { matrixEventId: "$delivered" }));
    const repository = createRepositoryMock({
      approveReply: vi.fn().mockResolvedValue({ replyId, status: "sending" }),
      getReply: vi.fn().mockResolvedValue(reply("sending")),
      getPermission: replyAllowed(),
      markReplySent,
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    expect(await approve(app)).toEqual({ status: 202, body: { replyId, status: "sent", matrixEventId: "$delivered" } });
    expect(deliver).toHaveBeenCalledWith(ownerId, roomId, { body: "Approved body", clientTxnId: replyId });
    expect(markReplySent).toHaveBeenCalledWith({ ownerId, replyId, matrixEventId: "$delivered" });
  });

  it("marks the reply failed when delivery fails", async () => {
    const deliver = vi.fn(async () => {
      throw new MessagingBridgeServiceError("not_found");
    });
    const markReplyFailed = vi.fn().mockResolvedValue(reply("failed", { failureCode: "send_failed" }));
    const repository = createRepositoryMock({
      approveReply: vi.fn().mockResolvedValue({ replyId, status: "sending" }),
      getReply: vi.fn().mockResolvedValue(reply("sending")),
      getPermission: replyAllowed(),
      markReplyFailed,
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });

    expect(await approve(app)).toEqual({ status: 202, body: { replyId, status: "failed" } });
    expect(markReplyFailed).toHaveBeenCalledWith({ ownerId, replyId, failureCode: "send_failed" });
  });

  it("leaves the reply sending when no bridge is configured", async () => {
    const getReply = vi.fn();
    const repository = createRepositoryMock({
      approveReply: vi.fn().mockResolvedValue({ replyId, status: "sending" }),
      getReply,
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: null });

    expect(await approve(app)).toEqual({ status: 202, body: { replyId, status: "sending" } });
    expect(getReply).not.toHaveBeenCalled();
  });

  it("does not send a reply that was cancelled after approval", async () => {
    const deliver = vi.fn();
    const markReplySent = vi.fn();
    const repository = createRepositoryMock({
      approveReply: vi.fn().mockResolvedValue({ replyId, status: "sending" }),
      getReply: vi.fn().mockResolvedValue(reply("cancelled", { cancelReason: "permission_revoked" })),
      markReplySent,
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver as never) });

    expect(await approve(app)).toEqual({ status: 202, body: { replyId, status: "cancelled" } });
    expect(deliver).not.toHaveBeenCalled();
    expect(markReplySent).not.toHaveBeenCalled();
  });

  it("does not send when the room no longer allows replies", async () => {
    const deliver = vi.fn();
    const markReplyFailed = vi.fn().mockResolvedValue(reply("failed", { failureCode: "permission_denied" }));
    const repository = createRepositoryMock({
      approveReply: vi.fn().mockResolvedValue({ replyId, status: "sending" }),
      getReply: vi.fn().mockResolvedValue(reply("sending")),
      markReplyFailed,
    });
    const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver as never) });

    expect(await approve(app)).toEqual({ status: 202, body: { replyId, status: "failed" } });
    expect(deliver).not.toHaveBeenCalled();
    expect(markReplyFailed).toHaveBeenCalledWith({ ownerId, replyId, failureCode: "permission_denied" });
  });
});

describe("retrying an approved reply that failed to deliver", () => {
  it("keeps it in drafts and sends it again with the same transaction id once approved again", async () => {
    const pglite = await KyselyPGlite.create();
    const repository = new MessagingKyselyRepository(pglite.dialect);
    await repository.bootstrap();
    try {
      const account = await linkTestAccount(repository, { ownerId, loginId: "wa_retry" });
      await repository.upsertConversation({ ownerId, roomId, networkSlug: "whatsapp", accountId: account.id, displayName: "Sara" });
      const permission = await repository.updatePermission({
        ownerId, roomId, baseRevision: 1, readEnabled: true, replyEnabled: true, automationEnabled: false, mentionOnly: false, grantedBy: ownerId,
      });
      const created = await repository.createReply({
        ownerId, roomId, source: "hermes", status: "approval_required", body: "Approved body",
        permissionRevision: permission.revision, clientTxnId: "txn_retry",
      });
      let bridgeUp = false;
      const deliver = vi.fn(async (_owner: string, _room: string, body: { body: string; clientTxnId: string }) => {
        if (!bridgeUp) throw new MessagingBridgeServiceError("bridge_unavailable");
        return { eventId: "$retried", clientTxnId: body.clientTxnId, direction: "outgoing" as const, senderName: "You", kind: "text" as const, body: body.body, occurredAt: now, delivery: "sent" as const };
      });
      const app = createMessagingTestApp(repository, ownerId, { bridge: bridge(deliver) });
      const post = async (baseStatus: string) => {
        const res = await app.request(`/api/messages/drafts/${created.id}/approve`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ baseStatus }),
        });
        return { status: res.status, body: await res.json() };
      };

      // The bridge is down when the owner approves.
      expect(await post("approval_required")).toEqual({ status: 202, body: { replyId: created.id, status: "failed" } });
      const drafts = await (await app.request("/api/messages/drafts")).json() as { drafts: Array<{ replyId: string; status: string }> };
      expect(drafts.drafts).toEqual([expect.objectContaining({ replyId: created.id, status: "failed" })]);

      // Once it is back, approving the failed reply again delivers it under the same transaction id.
      bridgeUp = true;
      expect(await post("failed")).toEqual({ status: 202, body: { replyId: created.id, status: "sent", matrixEventId: "$retried" } });
      expect(deliver.mock.calls.map((call) => call[2].clientTxnId)).toEqual([created.id, created.id]);
      await expect(repository.getReply({ ownerId, replyId: created.id })).resolves.toMatchObject({ status: "sent", failureCode: undefined });
      expect((await post("failed")).status).toBe(404);
    } finally {
      await repository.destroy();
    }
  });
});

describe("approved replies in serverless bridge rooms", () => {
  it("lets the owner enable replies and deliver an approved draft in a room id without a server part", async () => {
    // Room versions 12+ (the deployed homeserver) mint room ids with no `:server` suffix.
    const serverless = "!Xh0vAq3c9V_7f-kZQe2rTnYbLmP4sWdUoJ1iGy5aE8";
    const pglite = await KyselyPGlite.create();
    const repository = new MessagingKyselyRepository(pglite.dialect);
    await repository.bootstrap();
    try {
      const account = await linkTestAccount(repository, { ownerId, loginId: "wa_v12" });
      await repository.upsertConversation({ ownerId, roomId: serverless, networkSlug: "whatsapp", accountId: account.id, displayName: "Sara" });
      const deliver = vi.fn(async (_owner: string, _room: string, body: { body: string; clientTxnId: string }) => ({
        eventId: "$Fq1Zr0serverlessEventId", clientTxnId: body.clientTxnId, direction: "outgoing" as const, senderName: "You",
        kind: "text" as const, body: body.body, occurredAt: now, delivery: "sent" as const,
      }));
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
    } finally {
      await repository.destroy();
    }
  });
});
