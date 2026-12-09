import { sql } from "kysely";
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { CollaborationChatCommands } from "../../packages/gateway/src/chat/collaboration-commands.js";
import { auditSlackStoredContext } from "../../packages/gateway/src/slack/storage-scrub.js";
import { enqueueSlackCompanyPrompt } from "./slack-company-queue-support.js";
import { createSlackMessagingFixture } from "./slack-messaging-fixture.js";
import { priorSlackRequest, priorSlackSender } from "./slack-prior-writer-fixture.js";

it("claims a stored second retry using the original Slack sender and receipt", async () => {
  const f = await createSlackMessagingFixture();
  try {
    const { chatId, scopeId, repository, now } = await enqueueSlackCompanyPrompt(f.fixture, priorSlackRequest, priorSlackSender);
    const original = await f.db.updateTable("chat_queued_turns").set({ status: "interrupted" })
      .where("chat_id", "=", chatId).returningAll().executeTakeFirstOrThrow();
    await sql`UPDATE slack_company_inbox SET state = 'accepted', queued_turn_id = ${original.id}
      WHERE id = ${original.actor_request_id}::uuid`.execute(f.db);
    let parent = original.id;
    for (const sequence of [2, 3]) {
      const id = `qturn_slack_retry_${sequence}`;
      await f.db.insertInto("chat_queued_turns").values({ ...original, id, accepted_seq: sequence,
        client_request_id: `req_slack_retry_${sequence}`, actor_request_id: `50000000-0000-4000-8000-00000000000${sequence}`,
        parts: JSON.stringify([{ type: "text", text: priorSlackRequest }]), retry_of_queued_turn_id: parent,
        status: sequence === 2 ? "interrupted" : "queued" }).execute();
      parent = id;
    }

    const claimed = await repository.claimNextQueuedTurn({ type: "personal", ownerId: f.actors.owner }, {
      chatId, collaborationScopeId: scopeId, turnId: "cturn_slack_retry", runId: "run_slack_retry",
      messageId: "msg_slack_retry", claimedAt: now });
    expect(claimed?.message.parts).toEqual([{ type: "text", text: priorSlackSender }]);
    expect(claimed?.queuedTurn.parts).toEqual(claimed?.message.parts);
    const row = await f.db.selectFrom("chat_queued_turns").select("parts").where("id", "=", parent).executeTakeFirstOrThrow();
    expect(row.parts).toEqual([{ type: "text", text: priorSlackSender }]);
  } finally { await f.fixture.destroy(); }
});

it.each([true, false])("checks a prior-writer retry after its parent is deleted (receipt retained=%s)", async retained => {
  const f = await createSlackMessagingFixture();
  try {
    const { chatId, scopeId, repository, now } = await enqueueSlackCompanyPrompt(f.fixture, priorSlackRequest, priorSlackSender);
    const original = await f.db.updateTable("chat_queued_turns").set({ status: "interrupted" })
      .where("chat_id", "=", chatId).returningAll().executeTakeFirstOrThrow();
    await sql`UPDATE slack_company_inbox SET state = 'accepted', queued_turn_id = ${original.id}
      WHERE id = ${original.actor_request_id}::uuid`.execute(f.db);
    const commands = new CollaborationChatCommands({ db: f.db, now: () => new Date(now),
      submitApproval: async () => { throw new Error("Unexpected approval"); },
      submitCancellation: async () => { throw new Error("Unexpected cancellation"); } });
    const chat = await f.db.selectFrom("chats").select("revision").where("id", "=", chatId).executeTakeFirstOrThrow();
    const retry = await commands.retry({ scopeId, actorId: f.actors.owner, requestId: original.id,
      newRequestId: "qturn_prior_writer_retry", expectedRevision: Number(chat.revision), clientRequestId: randomUUID(), payloadHash: "e".repeat(64) });
    expect(retry.request?.id).toBe("qturn_prior_writer_retry");
    await f.db.deleteFrom("chat_queued_turns").where("id", "=", original.id).execute();
    const copied = await f.db.selectFrom("chat_queued_turns").select(["parts", "retry_of_queued_turn_id"])
      .where("id", "=", "qturn_prior_writer_retry").executeTakeFirstOrThrow();
    expect(copied).toEqual({ parts: [{ type: "text", text: priorSlackRequest }], retry_of_queued_turn_id: null });
    if (!retained) await sql`DELETE FROM slack_company_inbox WHERE id = ${original.actor_request_id}::uuid`.execute(f.db);
    expect((await auditSlackStoredContext(f.db)).unverified).toBeGreaterThan(0);
    const claim = repository.claimNextQueuedTurn({ type: "personal", ownerId: f.actors.owner }, { chatId,
      collaborationScopeId: scopeId, turnId: "cturn_orphan", runId: "run_orphan", messageId: "msg_orphan", claimedAt: now });
    if (retained) {
      expect((await claim)?.message.parts).toEqual([{ type: "text", text: priorSlackSender }]);
    } else {
      await expect(claim).rejects.toThrow("Slack receipt unavailable");
      expect(await f.db.selectFrom("chat_messages").select("id").where("id", "=", "msg_orphan").executeTakeFirst()).toBeUndefined();
    }
  } finally { await f.fixture.destroy(); }
});
