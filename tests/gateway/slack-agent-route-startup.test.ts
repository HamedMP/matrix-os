import { expect, it, vi } from "vitest";
import { createSlackAgentRouteLane } from "../../packages/gateway/src/startup/slack-agent-route-lane.js";
import type { SlackBotPlatform } from "../../packages/gateway/src/startup/slack-platform.js";
import type { SlackAgentChannel, SlackPrivateThreadContextResponse, SlackThreadContextEnvelope } from "@matrix-os/contracts/slack-bridge";
import type { QueryExecutorProvider } from "kysely";
import type { BotIntegrationClient } from "../../packages/gateway/src/bots/integration-client.js";

const ownerId = "user_test", machineId = "a1234567-1234-4123-8123-123456789abc", handle = "tester-dev";
const source: SlackAgentChannel = { ownerId, runtimeId: machineId, teamId: "T123", appId: "A123", channelId: "C456",
  senderId: "U123", name: "review-test", sourceId: "a".repeat(64), installationGeneration: 1 };
const platform: SlackBotPlatform = { handle, runtimeSlot: "dev", machineId, platformUrl: "https://example.test", token: "a".repeat(64),
  devTarget: { ownerId, botId: "bot_12345678", chatId: "chat_12345678", machineId, handle, appId: "A123", teamId: "T123", channelId: "C999", agentRoutes: true } };
const repository = {repositoryId:"123",fullName:"acme/fixture"};
const options = { repository, platform, ownerId, computerId: handle, transact: vi.fn(), isActiveManagedAgent: vi.fn() };

it("exposes no routed worker or discovery on the ordinary pilot, foreign owner or computer", () => {
  for (const changed of [{ ownerId: "user_other" }, { computerId: "other" }, { platform: null },
    { platform: { ...platform, runtimeSlot: "primary" } }, { platform: { ...platform, devTarget: { ...platform.devTarget!, agentRoutes: undefined } } }]) {
    expect(createSlackAgentRouteLane({...options,...changed})).toBeUndefined();
  }
});

it("rechecks only the requested channel, rejects a changed installation and uses only the supplied GitHub Developer client", async () => {
  const github: Pick<BotIntegrationClient, "call" | "inventory"> = { call: vi.fn(), inventory: vi.fn() };
  const list = vi.fn(async () => [source]);
  const lane = createSlackAgentRouteLane({...options, github, listChannels:list})!;
  expect(lane.worker.github).toBe(github);
  const snapshot = {...source, agentId:"bot_reviewer",chatId:"chat_reviewer",github:{...repository,connectionId:"github-developer:123",grantId:"repo",revision:1},kind:"review" as const,routeId:"grant_review",revision:1};
  const signal = new AbortController().signal;
  expect(await lane.worker.verifySource(snapshot,signal)).toBe(true);
  expect(list).toHaveBeenCalledWith(signal, source.channelId);
  list.mockClear();
  expect(await lane.worker.verifySource({...snapshot,github:{...snapshot.github,connectionId:"old_oauth"}},signal)).toBe(false);
  expect(list).not.toHaveBeenCalled();
  expect(await lane.worker.verifySource({...snapshot,github:{...snapshot.github,repositoryId:"999"}},signal)).toBe(false);
  expect(list).not.toHaveBeenCalled();
  expect(await lane.worker.verifySource({...snapshot, installationGeneration:2},signal)).toBe(false);
  expect(createSlackAgentRouteLane({...options,listChannels:list})?.worker.github).toBeUndefined();
});

const pilotTarget = platform.devTarget!;
const enrolledEvent: SlackThreadContextEnvelope = {
  ownerId, runtimeId: machineId, botId: pilotTarget.botId, chatId: pilotTarget.chatId, grantId: "b".repeat(64),
  source: { version: 1, ownerMention: false, textDigest: "c".repeat(64), proof: "d".repeat(64) },
  event: { appId: pilotTarget.appId, teamId: pilotTarget.teamId, channelId: pilotTarget.channelId,
    eventId: "Ev123", userId: "U123", threadTs: "1796000000.000001", ts: "1796000010.000002",
    text: "Could you take another look at this?" },
};
const pilotReviewRule = {
  appId: pilotTarget.appId, teamId: pilotTarget.teamId, channelId: pilotTarget.channelId,
  pilotBotId: pilotTarget.botId, pilotChatId: pilotTarget.chatId, pilotGrantId: enrolledEvent.grantId,
  ownerId, agentId: "bot_reviewer", chatId: "chat_reviewer", bindingCreatedAt: "2026-11-28T00:00:00Z",
  runtimeId: machineId, routeId: "rgr_7ec00000000000000000000000000000", revision: 2,
  enabled: true, enabledAfter: "2026-11-29T00:00:00Z",
  github: { ...repository, connectionId: "github-developer:123", grantId: "repo", revision: 1 },
};
const pilotThread: SlackPrivateThreadContextResponse = {
  available: true, untrusted: true, partial: false, recipientUserId: "U999",
  channel: { id: pilotTarget.channelId, name: "tech" },
  messages: [
    { ts: enrolledEvent.event.threadTs, user: "U456", text: "Please review https://github.com/acme/fixture/pull/42" },
    { ts: enrolledEvent.event.ts, thread_ts: enrolledEvent.event.threadTs, user: enrolledEvent.event.userId, text: enrolledEvent.event.text },
  ],
};

function pilotLane(reviewPolicy?: string | null) {
  const github: Pick<BotIntegrationClient, "call" | "inventory"> = { call: vi.fn(), inventory: vi.fn() };
  const rule = { ...pilotReviewRule, ...(reviewPolicy === undefined ? {} : { reviewPolicy }) };
  const current = vi.fn(async () => true);
  const read = vi.fn(async (): Promise<SlackPrivateThreadContextResponse | null> => pilotThread);
  const lane = createSlackAgentRouteLane({ ...options, github,
    pilotReviewRules: { resolve: async () => rule, current }, readPilotReviewThread: read,
  })!;
  const tx = {} as QueryExecutorProvider;
  return { worker: lane.worker, tx, current, read };
}

it("passes an approved policy's linkless follow-up into the queue while legacy review still requires a target", async () => {
  const classified = pilotLane("Review follow-ups about a PR already in the thread.");
  const route = await classified.worker.resolvePilotReview!(enrolledEvent, classified.tx);
  expect(route?.pilotReview?.access.source.threadTs).toBe(enrolledEvent.event.threadTs);
  expect(classified.read).not.toHaveBeenCalled();
  const legacy = pilotLane();
  expect(await legacy.worker.resolvePilotReview!(enrolledEvent, legacy.tx)).toBeNull();
  expect(await legacy.worker.resolvePilotReview!({
    ...enrolledEvent, event: { ...enrolledEvent.event, text: "Please review https://github.com/acme/fixture/pull/42" },
  }, legacy.tx)).toMatchObject({ routeId: pilotReviewRule.routeId });
  const paused = pilotLane(null);
  expect(await paused.worker.resolvePilotReview!({
    ...enrolledEvent, event: { ...enrolledEvent.event, text: "Please review https://github.com/acme/fixture/pull/42" },
  }, paused.tx)).toBeNull();
});

it("loads replies using the signed event root and suppresses data after revocation or a mismatched source", async () => {
  const { worker, tx, current, read } = pilotLane("Review relevant follow-ups.");
  const route = (await worker.resolvePilotReview!(enrolledEvent, tx))!;
  const signal = new AbortController().signal;
  expect(await worker.readPilotThread!(route, signal)).toEqual(pilotThread);
  expect(read).toHaveBeenCalledExactlyOnceWith(route.pilotReview.access, signal);

  current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect(await worker.readPilotThread!(route, signal)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);

  expect(await worker.readPilotThread!({ ...route, sourceId: "e".repeat(64) }, signal)).toBeNull();
  current.mockResolvedValueOnce(false);
  expect(await worker.readPilotThread!(route, signal)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);

  read.mockResolvedValueOnce({ ...pilotThread, messages: [{ ts: "1796000030.000001", thread_ts: "1796000020.000001", text: "Wrong thread" }] });
  expect(await worker.readPilotThread!(route, signal)).toBeNull();
});
