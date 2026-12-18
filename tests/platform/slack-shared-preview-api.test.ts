import { describe, expect, it, vi } from "vitest";
import { createSlackApi, SLACK_SHARED_PREVIEW_BOT_SCOPES, SlackApiError } from "../../packages/platform/src/slack/api.js";

const origin = "https://preview.example.com";
const profile = { origin, channelIds: ["C123", "G456"] };
const options = { clientId: "123.456", clientSecret: "fixture", sharedPreview: profile };
const token = "xoxb-fixture";
const credentials = {
  app_id: "A123", team: { id: "T123" }, bot_user_id: "U456", authed_user: { id: "U123" },
  access_token: token, token_type: "bot", scope: "groups:read,chat:write,im:history,groups:history",
};
const channel = {
  id: "C123", name: "test-a", is_private: true, is_member: true, is_channel: true, is_shared: false,
  is_ext_shared: false, is_archived: false,
};
const challenge = `Connect your Matrix account privately: ${origin}/slack/link?token=${"a".repeat(43)}`;

function fixture(data: object) {
  const fetchImpl = vi.fn(async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) => Response.json({ ok: true, ...data }));
  return { api: createSlackApi({ ...options, fetchImpl }), fetchImpl };
}

describe("shared Slack installation Preview", () => {
  it("requires a dedicated profile with private-channel candidates and a canonical HTTPS origin", () => {
    for (const sharedPreview of [{ origin, channelIds: [] }, { origin, channelIds: ["D123"] },
      { ...profile, origin: "http://preview.example.com" }, { ...profile, origin: origin + "/other" }]) {
      expect(() => createSlackApi({ ...options, sharedPreview })).toThrow();
    }
    for (const mixed of [{ readOnlyDev: { channelId: "C123" } }, { readOnlyPrivateChannel: "C123" }, { metadataChannels: ["C789"] }]) {
      expect(() => createSlackApi({ ...options, ...mixed })).toThrow();
    }
  });

  it("exchanges only the four requested bot scopes and keeps the installer identity", async () => {
    expect(SLACK_SHARED_PREVIEW_BOT_SCOPES).toEqual(["groups:history", "groups:read", "im:history", "chat:write"]);
    const { api } = fixture(credentials);
    await expect(api.exchangeCode({ code: "fixture", redirectUri: origin })).resolves.toEqual({
      appId: "A123", teamId: "T123", botUserId: "U456", botToken: token, slackUserId: "U123",
    });
  });

  it.each([
    { scope: credentials.scope + ",reactions:write" }, { scope: credentials.scope + ",groups:read" },
    { scope: "groups:read,groups:history" }, { access_token: "xoxp-fixture" }, { refresh_token: "refresh" },
    { authed_user: { id: "U123", access_token: "xoxp-fixture" } }, { authed_user: { id: "U123", scope: "users:read" } },
    { authed_user: { id: "U123", token_type: "user" } }, { authed_user: undefined },
  ])("rejects overbroad, missing or user credentials %#", async fields => {
    const { api } = fixture({ ...credentials, ...fields });
    await expect(api.exchangeCode({ code: "fixture", redirectUri: origin })).rejects.toThrow(SlackApiError);
  });

  it("allows the connect challenge in an unthreaded DM only, without unfurls", async () => {
    const { api, fetchImpl } = fixture({ ts: "123.456" });
    const input = { token, text: challenge, channelId: "D123" };
    for (const change of [
      { text: "hello" }, { text: challenge.replace(origin, origin + ".invalid") }, { text: challenge + "&extra=1" },
      { text: challenge.slice(0, -1) }, { text: challenge.replace("/link", "/other") },
      { channelId: "C123" }, { channelId: "G456" }, { threadTs: "123.456" },
    ]) await expect(api.postMessage({ ...input, ...change })).rejects.toThrow(SlackApiError);
    await expect(api.addReaction({ token, channelId: "C123", ts: "123.456", name: "eyes" })).rejects.toThrow(SlackApiError);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(api.postMessage(input)).resolves.toEqual({ ts: "123.456" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({
      channel: "D123", text: challenge, mrkdwn: "false", parse: "none", link_names: "false", unfurl_links: "false", unfurl_media: "false",
    });
  });

  it("blocks history, replies and unapproved channel metadata before any provider calls", async () => {
    const { api, fetchImpl } = fixture({});
    for (const channelId of ["C123", "G456", "C789", "D123"]) {
      await expect(api.history({ token, channelId })).rejects.toThrow(SlackApiError);
      await expect(api.replies({ token, channelId, ts: "123.456" })).rejects.toThrow(SlackApiError);
    }
    for (const channelId of ["C789", "D123"]) {
      await expect(api.conversationInfo({ token, channelId })).rejects.toThrow(SlackApiError);
      await expect(api.hasChannelMember!({ token, channelId, userId: "U123" })).rejects.toThrow(SlackApiError);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("lists only approved private channels, checks their membership and exposes only the approved labels", async () => {
    const other = { ...channel, id: "G456", name: "test-b", is_channel: false, is_group: true };
    const { api, fetchImpl } = fixture({ channels: [channel, other, { ...channel, id: "C789" }], channel: other, members: ["U123"] });
    await expect(api.listWorkspaceChannels!({ token, signal: AbortSignal.timeout(1_000) })).resolves.toEqual({
      channels: [{ id: "C123", name: "test-a" }, { id: "G456", name: "test-b" }],
    });
    expect(new URL(String(fetchImpl.mock.calls[0]![0])).searchParams.get("types")).toBe("private_channel");
    await expect(api.conversationInfo({ token, channelId: "G456" })).resolves.toMatchObject({
      canAccess: true, workspaceChannel: { id: "G456", name: "test-b" },
    });
    await expect(api.hasChannelMember!({ token, channelId: "G456", userId: "U123" })).resolves.toBe(true);
  });

  it.each([
    { is_private: false }, { is_private: undefined }, { is_shared: true }, { is_org_shared: true },
    { is_ext_shared: true }, { is_ext_shared: undefined }, { is_pending_ext_shared: true },
    { pending_connected_team_ids: ["T123"] }, { is_archived: true }, { is_member: false }, { is_mpim: true },
  ])("withholds metadata and membership if channel status changes %#", async fields => {
    const invalid = { ...channel, ...fields };
    const { api, fetchImpl } = fixture({ channels: [invalid], channel: invalid, members: ["U123"] });
    await expect(api.listWorkspaceChannels!({ token, signal: AbortSignal.timeout(1_000) })).resolves.toEqual({ channels: [] });
    await expect(api.conversationInfo({ token, channelId: "C123" })).resolves.toEqual({
      canAccess: false, isExternalShared: expect.any(Boolean),
    });
    await expect(api.hasChannelMember!({ token, channelId: "C123", userId: "U123" })).resolves.toBe(false);
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes("conversations.members"))).toBe(false);
  });
});
