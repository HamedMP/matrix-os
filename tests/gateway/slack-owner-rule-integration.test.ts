import { createHash, createHmac } from "node:crypto";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import type { SlackThreadContextEnvelope } from "@matrix-os/contracts/slack-bridge";
import { createSlackApp } from "../../packages/platform/src/slack/wiring.js";
import type { SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import { createSlackHomeTransport } from "../../packages/platform/src/slack-home-transport.js";
import { createSlackOwnerClient } from "../../packages/gateway/src/startup/slack-owner-client.js";
import { registerOwnerSlack } from "../../packages/gateway/src/startup/slack-owner.js";
import { createPrivateSlackThreadContext } from "../../packages/gateway/src/slack/private-thread-context.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { createRealBotStateDatabase, insertChat } from "./bots/bot-state-support.js";
import { summaryRuntime } from "./slack-summary-runtime-support.js";
import { ownerRuleHarness } from "./slack-rule-tools-support.js";
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse())
    await close(); });
it.each(["new_message", "owner_mention", "coalesced"] as const)("owner Chat rule %s drives signed ingress into one English private zero-tool summary", async (scenario) => {
    const coalesced = scenario === "coalesced";
    const trigger = scenario === "owner_mention" ? scenario : "new_message";
    const fixture = await createRealBotStateDatabase();
    cleanup.push(fixture.destroy);
    const ownerId = "user_rules", botId = "bot_12345678", chatId = "chat_rules", runtimeId = "preview_runtime";
    const appId = "A123", teamId = "T123", ownerSlackId = "U123", channelId = "C123", organizationId = "org_rules", token = "a".repeat(64);
    let summaryNow = new Date();
    const date = summaryNow, second = Math.floor(date.getTime() / 1000), root = `${second - 5}.000001`;
    const laterTs = `${second}.000003`, laterText = "The rollback drill is also blocked.";
    const config = { appId, clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32), tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://platform.example" };
    await insertChat(fixture.db, chatId, ownerId);
    await fixture.db.insertInto("bot_chat_bindings").values({ owner_id: ownerId, bot_id: botId, chat_id: chatId, kind: "direct", created_at: date, removed_at: null }).execute();
    const grant = { ownerId, botId, chatId, runtimeId, appId, teamId, channelId, organizationId, ownerSlackId, installationGeneration: 1, linkCreatedAt: date.toISOString(), scope: "channel" as const };
    const grantId = createHash("sha256").update(JSON.stringify(grant)).digest("hex");
    const gateway = new Hono(), home = createSlackHomeTransport({ fetchImpl: async (url, init) => gateway.fetch(new Request(url, init)) });
    const opening = { user: "U456", ts: root, text: "Release risk: deployment checklist is incomplete." };
    const history = [opening, ...Array.from({ length: 44 }, (_, i) => ({
        user: "U456", ts: `${second - 4}.${String(i + 1).padStart(6, "0")}`, thread_ts: root, text: "Earlier discussion.",
    })), { user: "U456", ts: laterTs, thread_ts: root, text: laterText }];
    const api = { conversationInfo: vi.fn(async () => ({ canAccess: true, isExternalShared: false, channelMetadata: { id: channelId, name: "tech" } })), hasChannelMember: vi.fn(async () => true), replies: vi.fn(async ({ cursor }: { cursor?: string }) => {
        if (!coalesced) return { messages: [opening], hasMore: false };
        const end = Number(cursor ?? 0) + 15;
        return { messages: history.slice(end - 15, end), hasMore: end < history.length, nextCursor: end < history.length ? String(end) : undefined };
    }), postMessage: vi.fn(), addReaction: vi.fn(), history: vi.fn(), exchangeCode: vi.fn() };
    const platform = await createSlackApp({ db: fixture.db as unknown as Kysely<SlackDatabase>, config, api, startCleanup: false, now: () => date, resolveActor: async () => null, requireOrgAdmin: async () => false, isCurrentMember: async () => true, authorizeChannelBinding: async () => false, authorizeReply: async () => true, resolveDestination: async () => ({ ownerId, runtimeId }), authenticateRuntime: async () => ({ ownerId, runtimeId }), contextGrant: grant, dispatch: vi.fn(), dispatchContext: async (envelope: SlackThreadContextEnvelope) => { await home({ ownerId, token, origin: "https://gateway.example" }, "context", envelope); } });
    cleanup.push(platform.close);
    await platform.repository.saveInstallation({ appId, teamId, organizationId, installedBy: ownerId, botUserId: "UBOT", encryptedBotToken: encryptSlackToken("xoxb-synthetic", config.tokenEncryptionKey, `${appId}:${teamId}`) });
    await platform.repository.createChallenge({ hash: "f".repeat(64), appId, teamId, slackUserId: ownerSlackId });
    await platform.repository.completeLink({ hash: "f".repeat(64), actorId: ownerId, organizationId });
    const client = createSlackOwnerClient({ platformUrl: config.publicBaseUrl, handle: "pr-3482", token, fetchImpl: async (url, init) => platform.routes.fetch(new Request(url, init)) });
    const summaries = await createSlackMentionSummaries({ db: fixture.db, ownerId, runtimeId, now: () => summaryNow, authorize: client.readThreadContextAccess, readThread: client.readSummaryThread });
    cleanup.push(summaries.close);
    const context = await createPrivateSlackThreadContext({ db: fixture.db, ownerId, runtimeId, authorize: client.readThreadContextAccess, onReceive: summaries.receive });
    const bridge = registerOwnerSlack({ app: gateway, ownerId, token, context, summaries, startDrain: false, authority: { authorize: async () => { throw Error("No collaboration"); } } });
    cleanup.push(bridge.close);
    const push = async (eventId: string, ts: string, text: string) => { const body = JSON.stringify({ type: "event_callback", api_app_id: appId, team_id: teamId, event_id: eventId, event: { type: "message", channel_type: "channel", channel: channelId, user: "U456", thread_ts: root, ts, text } }); const timestamp = String(Math.floor(date.getTime() / 1000)); const signature = createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex"); return platform.routes.request("/webhooks/slack/events", { method: "POST", body, headers: { "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${signature}` } }); };
    expect((await push("EvSeed", root, "Existing source enrollment, no policy")).status).toBe(200);
    await summaries.drain();
    expect(await fixture.db.selectFrom("chat_runs").select("id").execute()).toHaveLength(0);
    const harness = await ownerRuleHarness({ fixture, enrollment: { access: { ownerId, botId, chatId, runtimeId, grantId }, appId, teamId, channel: { id: channelId, name: "tech" } }, context, now: () => new Date(date.getTime() - 1000) });
    const instruction = coalesced ? "Summarize every new message in #tech in English, group for 10 seconds, focus on release risks. Do not reply in Slack."
        : trigger === "new_message" ? "From now on summarize every new message in #tech immediately in English, focus on release risks. Do not reply in Slack."
        : "Whenever teammates mention me in #tech, summarize immediately in English, focus on release risks. Do not reply in Slack.";
    const binding = await harness.turn(instruction);
    const cadence = coalesced ? { kind: "coalesce", seconds: 10 } as const : { kind: "immediate" } as const;
    const receipt = await harness.call(binding, { operation: "create", sourceId: harness.sourceId, ownerInstruction: instruction, definition: { trigger, cadence, focus: "release risks", language: "English" } });
    expect(receipt).toMatchObject({ saved: true, receipt: { language: "English", state: "active" } });
    await harness.finish();
    const reply = "Summary: The deployment checklist is incomplete.\nSuggested to-dos:\n- [ ] Review the deployment checklist.\nSource: #tech; current thread only.";
    const runtime = await summaryRuntime(fixture.db, summaries, ownerId, botId, reply);
    cleanup.push(runtime.close);
    const ts = `${Math.floor(date.getTime() / 1000)}.000001`, text = trigger === "new_message" ? "An ordinary release update without any mention" : "<@U123> please review the release risk";
    if (trigger === "owner_mention") {
        expect((await push("EvPlain", ts, "Ordinary context, no trigger")).status).toBe(200);
        await summaries.drain();
        expect(runtime.modelRequests).toHaveLength(0);
    }
    const triggerTs = `${Math.floor(date.getTime() / 1000)}.000002`;
    expect((await push("EvTrigger", triggerTs, text)).status).toBe(200);
    expect((await push("EvTrigger", triggerTs, text)).status).toBe(200);
    expect((await push("EvSameTimestamp", triggerTs, text)).status).toBe(200);
    if (coalesced) {
        expect((await push("EvLater", laterTs, laterText)).status).toBe(200);
        expect((await push("EvLater", laterTs, laterText)).status).toBe(200);
        await summaries.drain();
        expect(runtime.modelRequests).toHaveLength(0);
        summaryNow = new Date(date.getTime() + 11000);
    }
    await summaries.drain();
    await expect.poll(() => runtime.modelRequests.length).toBe(1);
    const threadUrl = `https://app.slack.com/client/${teamId}/${channelId}/thread/${channelId}-${root}`;
    const sourceLink = coalesced ? `\n\n[Slack message 1](${threadUrl}/${triggerTs}) · [Slack message 2](${threadUrl}/${laterTs})`
        : `\n\n[View Slack message](${threadUrl}/${triggerTs})`;
    await expect.poll(() => fixture.db.selectFrom("chat_messages").select("parts")
        .where("chat_id", "=", chatId).where("role", "=", "assistant").where("state", "=", "committed").execute())
        .toEqual([{ parts: [{ type: "text", text: reply }, { type: "text", text: sourceLink }] }]);
    const actual = JSON.stringify(runtime.modelRequests);
    expect(actual).toContain("Output language: \\\"English\\\"");
    expect(actual).toContain("release risks");
    expect(actual).toContain("deployment checklist");
    expect(actual).toContain(text);
    if (coalesced) {
        expect(api.replies.mock.calls.map(([{ cursor }]) => cursor)).toEqual([undefined, "15", "30"]);
        expect(actual).toContain(laterText);
        expect(actual.indexOf(laterText)).toBeLessThan(actual.indexOf("deployment checklist"));
    }
    expect(actual).not.toContain('"proof"');
    expect(runtime.modelRequests[0]!.tools ?? []).toEqual([]);
    expect(runtime.modelRequests[0]!.max_tokens).toBe(2048);
    expect(await fixture.db.selectFrom("bot_agent_sessions").select("bot_id").execute()).toHaveLength(0);
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(api.addReaction).not.toHaveBeenCalled();
    expect(await platform.repository.getReplyDestination({ appId, teamId, eventId: "EvTrigger" })).toBeNull();
}, 30000);
