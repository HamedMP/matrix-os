import { sql } from "kysely";
import { expect, it } from "vitest";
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
    const row = await f.db.selectFrom("chat_queued_turns").select("parts").where("id", "=", parent).executeTakeFirstOrThrow();
    expect(row.parts).toEqual([{ type: "text", text: priorSlackSender }]);
  } finally { await f.fixture.destroy(); }
});
