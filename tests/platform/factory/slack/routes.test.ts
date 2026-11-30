import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackApi, SlackApiError, SlackApiRateLimitError } from "../../../../packages/platform/src/slack/api.js";
import { registerPlatformFactorySlack } from "../../../../packages/platform/src/factory/slack/index.js";
import { AVATAR_ORIGIN, FACTORY_CHANNEL, MEMBER, ORG, OWNER, TEAM, clock, config, createFactorySlackFixture, type FactorySlackFixture } from "./helpers.js";

let fx: FactorySlackFixture;
beforeEach(async () => { fx = await createFactorySlackFixture(); });
afterEach(async () => { await fx.destroy(); });

const json = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fx.factorySlack.routes.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const bind = (body: unknown, headers: Record<string, string> = { origin: config.publicBaseUrl }) =>
  json(`/api/organizations/${ORG}/slack/factory-channels`, body, headers);
const publish = (body: Record<string, unknown>) => json("/internal/factory/slack/post", { clientMessageId: "msg.thr_000001.1", channel: FACTORY_CHANNEL, text: "Ada: on it", ...body });

describe("factory channel binding", () => {
  it("lets an org admin bind a factory channel and list it", async () => {
    const response = await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" });
    expect(response.status).toBe(200);
    expect(await fx.factorySlack.repository.findEnabledChannel(config.appId, TEAM, FACTORY_CHANNEL)).toMatchObject({ ownerId: OWNER, factoryId: "matrix-os" });
    const list = await fx.factorySlack.routes.request(`/api/organizations/${ORG}/slack/factory-channels`);
    expect(await list.json()).toEqual({ channels: [{ channel: FACTORY_CHANNEL, factoryId: "matrix-os", enabled: true }] });
  });

  it("refuses non-admins, foreign origins, signed-out callers and bad input", async () => {
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" }, { origin: "https://evil.example" })).status).toBe(403);
    fx.state.admin = false;
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" })).status).toBe(403);
    fx.state.admin = true; fx.state.actor = null;
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" })).status).toBe(401);
    fx.state.actor = OWNER;
    expect((await bind({ channel: "D0DIRECT01", factoryId: "matrix-os" })).status).toBe(422);
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "Bad Id" })).status).toBe(422);
    expect((await fx.factorySlack.routes.request("/api/organizations/not-an-org/slack/factory-channels", { method: "POST", headers: { origin: config.publicBaseUrl }, body: "{}" })).status).toBe(422);
    expect(await fx.factorySlack.repository.findEnabledChannel(config.appId, TEAM, FACTORY_CHANNEL)).toBeNull();
  });

  it("refuses externally shared or inaccessible channels", async () => {
    fx.api.conversationInfo.mockResolvedValueOnce({ isExternalShared: true, canAccess: true });
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" })).status).toBe(403);
    fx.api.conversationInfo.mockResolvedValueOnce({ isExternalShared: false, canAccess: false });
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" })).status).toBe(403);
  });

  // Fault detected: an admin could not switch off a binding once the bot had lost access to the channel.
  it("lets an admin disable a binding after the bot lost access to the channel", async () => {
    await fx.bindFactoryChannel();
    fx.api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: false });
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os", enabled: false })).status).toBe(200);
    expect(await fx.factorySlack.repository.findEnabledChannel(config.appId, TEAM, FACTORY_CHANNEL)).toBeNull();
    expect((await bind({ channel: FACTORY_CHANNEL, factoryId: "matrix-os" })).status).toBe(403);
  });
});

describe("factory Slack publish", () => {
  beforeEach(async () => { await fx.bindFactoryChannel(); });

  it("posts plain text once and returns the first result for a repeat", async () => {
    const first = await publish({ threadTs: "1712345678.000100" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ts: "1712345699.000100", duplicate: false });
    expect(fx.api.postMessage).toHaveBeenCalledWith(expect.objectContaining({ channelId: FACTORY_CHANNEL, threadTs: "1712345678.000100", text: "Ada: on it" }));
    const repeat = await publish({ threadTs: "1712345678.000100" });
    expect(await repeat.json()).toEqual({ ts: "1712345699.000100", duplicate: true });
    expect(fx.api.postMessage).toHaveBeenCalledTimes(1);
    expect((await publish({ threadTs: "1712345678.000100", text: "other text" })).status).toBe(409);
  });

  it("refuses callers that are not the owner's main computer and channels that are not the owner's factory channel", async () => {
    fx.state.mainComputer = null;
    expect((await publish({})).status).toBe(401);
    fx.state.mainComputer = MEMBER;
    expect((await publish({})).status).toBe(403);
    fx.state.mainComputer = OWNER;
    expect((await publish({ channel: "C0COMPANY1" })).status).toBe(403);
    await fx.bindFactoryChannel(FACTORY_CHANNEL, false);
    expect((await publish({})).status).toBe(403);
    expect(fx.api.postMessage).not.toHaveBeenCalled();
  });

  // Fault detected: a former organization member's computer kept posting and reacting through the bot.
  it("refuses posts and reactions once the channel owner left the organization", async () => {
    fx.state.ownerMember = false;
    expect((await publish({})).status).toBe(403);
    expect((await json("/internal/factory/slack/react", { channel: FACTORY_CHANNEL, ts: "1712345678.000100", emoji: "eyes" })).status).toBe(403);
    expect(fx.api.postMessage).not.toHaveBeenCalled();
    expect(fx.api.addReaction).not.toHaveBeenCalled();
  });

  // Fault detected: employee posts kept the bot's name and icon, or factory messages lost the bot identity.
  it("posts as the employee persona when given, and as the bot otherwise", async () => {
    const iconUrl = `${AVATAR_ORIGIN}/factory/avatars/${"a".repeat(43)}`;
    expect((await publish({ username: "Ada", iconUrl })).status).toBe(200);
    expect(fx.api.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ username: "Ada", iconUrl }));
    expect((await publish({ clientMessageId: "msg.thr_000001.2", username: "Ada" })).status).toBe(200);
    expect(fx.api.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ username: "Ada" }));
    expect(fx.api.postMessage.mock.lastCall?.[0]).not.toHaveProperty("iconUrl");
    expect((await publish({ clientMessageId: "msg.thr_000001.3" })).status).toBe(200);
    expect(fx.api.postMessage.mock.lastCall?.[0]).not.toHaveProperty("username");
  });

  // Fault detected: a main computer could make the Slack app show any image from any host, or a changed
  // avatar origin made every employee reply fail.
  it("never posts an icon URL that is not one of the platform's avatar URLs", async () => {
    const foreign = [
      `https://evil.example.com/factory/avatars/${"a".repeat(43)}`, `${AVATAR_ORIGIN}/other/${"a".repeat(43)}`,
      `${AVATAR_ORIGIN}/factory/avatars/short`,
    ];
    for (const [index, iconUrl] of foreign.entries()) {
      expect((await publish({ clientMessageId: `msg.thr_foreign.${index + 1}`, username: "Ada", iconUrl })).status).toBe(200);
      expect(fx.api.postMessage.mock.lastCall?.[0]).toMatchObject({ username: "Ada" });
      expect(fx.api.postMessage.mock.lastCall?.[0]).not.toHaveProperty("iconUrl");
    }
    const calls = fx.api.postMessage.mock.calls.length;
    expect((await publish({ clientMessageId: "msg.thr_foreign.8", username: "Ada", iconUrl: `http://api.matrix-os.com/factory/avatars/${"a".repeat(43)}` })).status).toBe(422);
    expect((await publish({ clientMessageId: "msg.thr_foreign.9", username: "Ada\nAdmin" })).status).toBe(422);
    expect(fx.api.postMessage.mock.calls.length).toBe(calls);
  });

  it("refuses text over 4 KiB and unknown fields", async () => {
    expect((await publish({ text: "x".repeat(4 * 1024 + 1) })).status).toBe(422);
    expect((await publish({ unfurl: true })).status).toBe(422);
    expect(fx.api.postMessage).not.toHaveBeenCalled();
  });

  it("releases a rate-limited post for retry and reports Retry-After", async () => {
    fx.api.postMessage.mockRejectedValueOnce(new SlackApiRateLimitError("42"));
    const limited = await publish({});
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("42");
    expect((await publish({})).status).toBe(200);
    expect(fx.api.postMessage).toHaveBeenCalledTimes(2);
  });

  // Fault detected: a channel that became Slack Connect shared after it was enabled kept receiving run output.
  it("refuses posts and reactions once the channel is externally shared or the bot lost access", async () => {
    const react = () => json("/internal/factory/slack/react", { channel: FACTORY_CHANNEL, ts: "1712345678.000100", emoji: "eyes" });
    fx.api.conversationInfo.mockResolvedValue({ isExternalShared: true, canAccess: false });
    expect((await publish({})).status).toBe(403);
    expect((await react()).status).toBe(403);
    fx.api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: false });
    expect((await publish({})).status).toBe(403);
    expect(fx.api.postMessage).not.toHaveBeenCalled();
    expect(fx.api.addReaction).not.toHaveBeenCalled();
    fx.api.conversationInfo.mockResolvedValue({ isExternalShared: false, canAccess: true });
    expect(await (await publish({})).json()).toEqual({ ts: "1712345699.000100", duplicate: false });
  });

  it("asks the caller to retry when Slack rate-limits the channel check", async () => {
    fx.api.conversationInfo.mockRejectedValueOnce(new SlackApiRateLimitError("7"));
    const limited = await publish({});
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("7");
    expect(fx.api.postMessage).not.toHaveBeenCalled();
    expect((await publish({})).status).toBe(200);
  });

  it("marks a failed send uncertain and never replays it", async () => {
    fx.api.postMessage.mockRejectedValueOnce(new SlackApiError());
    const failed = await publish({});
    expect(failed.status).toBe(409);
    expect(await failed.json()).toMatchObject({ error: { code: "slack_unavailable" }, delivery: "uncertain" });
    const retry = await publish({});
    expect(retry.status).toBe(409);
    expect(fx.api.postMessage).toHaveBeenCalledTimes(1);
  });

  it("escapes Slack markup exactly once on the wire", async () => {
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/conversations.info")) return new Response(JSON.stringify({ ok: true, channel: { is_member: true, is_ext_shared: false } }), { status: 200 });
      bodies.push(String(init?.body));
      return new Response(JSON.stringify({ ok: true, ts: "1712345700.000100" }), { status: 200 });
    }) as unknown as typeof fetch;
    await fx.factorySlack.close();
    fx.factorySlack = await registerPlatformFactorySlack({
      db: fx.db, config, slackRepository: fx.slackRepository, api: createSlackApi({ clientId: config.clientId, clientSecret: config.clientSecret, fetchImpl }),
      startCleanup: false, now: () => clock, log: () => undefined, resolveActor: async () => OWNER, requireOrgAdmin: async () => true,
      isCurrentMember: async () => true, authorizeFactoryChannel: async ({ actorId }) => ({ ownerId: actorId }),
      authenticateMainComputer: async () => ({ ownerId: OWNER }), forwardToOwner: async () => ({ status: 200 }),
    });
    expect((await publish({ text: "<!channel> & <@U0NIMA0001>" })).status).toBe(200);
    const text = new URLSearchParams(bodies[0]).get("text");
    expect(text).toBe("&lt;!channel&gt; &amp; &lt;@U0NIMA0001&gt;");
  });

  it("drops expired publish intents after 24 hours", async () => {
    await publish({});
    expect(await fx.factorySlack.repository.cleanup()).toBe(0);
    const later = new (await import("../../../../packages/platform/src/factory/slack/repository.js")).FactorySlackRepository(fx.db, { now: () => new Date(clock.getTime() + 25 * 3_600_000) });
    expect(await later.cleanup()).toBe(1);
  });
});

describe("factory Slack reactions", () => {
  beforeEach(async () => { await fx.bindFactoryChannel(); });

  it("adds an acknowledgement reaction in the owner's factory channel only", async () => {
    const react = (channel: string) => json("/internal/factory/slack/react", { channel, ts: "1712345678.000100", emoji: "eyes" });
    expect((await react(FACTORY_CHANNEL)).status).toBe(200);
    expect(fx.api.addReaction).toHaveBeenCalledWith(expect.objectContaining({ channelId: FACTORY_CHANNEL, ts: "1712345678.000100", name: "eyes" }));
    expect((await react("C0COMPANY1")).status).toBe(403);
    fx.api.addReaction.mockRejectedValueOnce(new SlackApiError());
    expect((await react(FACTORY_CHANNEL)).status).toBe(503);
    expect(fx.api.addReaction).toHaveBeenCalledTimes(2);
  });
});
