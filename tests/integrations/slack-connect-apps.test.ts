import { describe, expect, it, vi } from "vitest";
import { createSlackConnectOAuth } from "../../packages/gateway/src/integrations/slack-connect-apps/oauth.js";
import { createSlackConnectAction, SLACK_CONNECT_SCOPES } from "../../packages/gateway/src/integrations/slack-connect-apps/transport.js";

const callback = "https://matrix.test/api/integrations/slack/oauth/callback";
const config = { clientId: "123.456", clientSecret: "server-secret", redirectUri: callback };
const accessToken = "xoxp-fixture";
const credential = { accessToken, scopes: SLACK_CONNECT_SCOPES };
const granted = "channels:read,groups:read,channels:history,groups:history,im:history,mpim:history,search:read,chat:write,reactions:write";
const codeReply = { ok: true, team: { id: "T001" }, is_enterprise_install: false,
  authed_user: { id: "U001", token_type: "user", access_token: accessToken, scope: granted } };

function slackReply(body: unknown, status = 200) {
  return Response.json(body, { status });
}

describe("Slack Connect Apps OAuth", () => {
  it("requests only user scopes and binds a separately verified workspace and actor", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(slackReply(codeReply))
      .mockResolvedValueOnce(slackReply({ ok: true, team_id: "T001", user_id: "U001", team: "Acme", user: "jane" }));
    const oauth = createSlackConnectOAuth({ ...config, fetcher });
    const url = new URL(oauth.authorize("pending-state"));
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("state")).toBe("pending-state");
    expect(url.searchParams.get("redirect_uri")).toBe(callback);
    expect(url.searchParams.get("scope")).toBe("");
    expect(url.searchParams.get("user_scope")?.split(",").sort()).toEqual(granted.split(",").sort());

    const result = await oauth.exchange("temporary-code");
    expect(result).toMatchObject({ subject: "T001:U001", email: null, displayName: "jane · Acme", credentials: { accessToken, scopes: SLACK_CONNECT_SCOPES } });
    const [[tokenUrl, tokenRequest], [identityUrl, identityRequest]] = fetcher.mock.calls;
    expect(tokenUrl).toBe("https://slack.com/api/oauth.v2.access");
    expect(Object.fromEntries(tokenRequest!.body as URLSearchParams)).toEqual({ code: "temporary-code", redirect_uri: callback,
      client_id: "123.456", client_secret: "server-secret" });
    expect(identityUrl).toBe("https://slack.com/api/auth.test");
    expect(identityRequest?.headers).toMatchObject({ Authorization: `Bearer ${accessToken}` });
  });

  it.each([
    ["bot token", { ...codeReply, authed_user: { ...codeReply.authed_user, token_type: "bot" } }],
    ["missing scope", { ...codeReply, authed_user: { ...codeReply.authed_user, scope: "chat:write" } }],
    ["workspace-wide grant", { ...codeReply, is_enterprise_install: true }],
    ["unexpected rotating grant", { ...codeReply, authed_user: { ...codeReply.authed_user, expires_in: 43200, refresh_token: "xoxe-fixture" } }],
    ["OAuth error", { ok: false, error: "invalid_code" }],
  ])("rejects %s before persisting a grant", async (_, reply) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(slackReply(reply));
    const oauth = createSlackConnectOAuth({ ...config, fetcher });
    await expect(oauth.exchange("temporary-code")).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects a user token whose workspace or actor differs from the grant", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(slackReply(codeReply))
      .mockResolvedValueOnce(slackReply({ ok: true, team_id: "T002", user_id: "U001" }));
    await expect(createSlackConnectOAuth({ ...config, fetcher }).exchange("temporary-code")).rejects.toThrow();
  });

  it("requires a documented revocation acknowledgement and permits retry", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(slackReply({ ok: true, revoked: false }))
      .mockResolvedValueOnce(slackReply({ ok: true, revoked: true }));
    const oauth = createSlackConnectOAuth({ ...config, fetcher });
    const stored = { ...credential, scopes: [...SLACK_CONNECT_SCOPES], clientId: config.clientId, subject: "T001:U001" };
    await expect(oauth.revoke(stored)).rejects.toThrow();
    await expect(oauth.revoke(stored)).resolves.toBeUndefined();
    expect(fetcher.mock.calls.map(([url, request]) => [url, request?.headers])).toEqual([
      ["https://slack.com/api/auth.revoke", { Authorization: `Bearer ${accessToken}` }],
      ["https://slack.com/api/auth.revoke", { Authorization: `Bearer ${accessToken}` }],
    ]);
  });
});

describe("direct Slack Connect Apps actions", () => {
  it.each([
    ["list_channels", { cursor: "opts==", limit: 3 }, "GET", "conversations.list",
      { cursor: "opts==", limit: "3", exclude_archived: "true", types: "public_channel,private_channel" }, { channels: [{ id: "C42" }], response_metadata: { next_cursor: "p2" } }],
    ["list_messages", { channel: "C42", cursor: "p2" }, "GET", "conversations.history",
      { channel: "C42", cursor: "p2", limit: "20" }, { messages: [{ ts: "123.456", text: "hello" }], has_more: true }],
    ["list_replies", { channel: "C42", ts: "123.456", cursor: "next==" }, "GET", "conversations.replies",
      { channel: "C42", ts: "123.456", limit: "15", cursor: "next==" }, { messages: [{ ts: "124.000", thread_ts: "123.456" }] }],
    ["search", { query: "hello from:me", page: 2, count: 4 }, "GET", "search.messages",
      { query: "hello from:me", page: "2", count: "4" }, { messages: { matches: [{ text: "hello" }], paging: { count: 4, page: 2 } } }],
    ["send_message", { channel: "C42", text: "hello" }, "POST", "chat.postMessage",
      { channel: "C42", text: "hello" }, { ts: "123.456", channel: "C42" }],
    ["send_message", { channel: "#qa", text: "root" }, "POST", "chat.postMessage",
      { channel: "#qa", text: "root" }, { ts: "123.456", channel: "C42" }],
    ["send_message", { channel: "C42", text: "reply", thread_ts: "123.456000" }, "POST", "chat.postMessage",
      { channel: "C42", text: "reply", thread_ts: "123.456000" }, { ts: "124.000", channel: "C42" }],
    ["react", { channel: "C42", timestamp: "123.456", emoji: ":tada:" }, "POST", "reactions.add",
      { channel: "C42", timestamp: "123.456", name: "tada" }, {}],
  ])("preserves %s inputs %j, execution order, and Slack response data", async (actionId, params, method, endpoint, payload, data) => {
    const approve = vi.fn(async () => {});
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (request, init) => {
      expect(approve).toHaveBeenCalledTimes(1);
      const url = new URL(String(request));
      expect(url.origin + url.pathname).toBe(`https://slack.com/api/${endpoint}`);
      expect(init?.headers).toMatchObject({ Authorization: `Bearer ${accessToken}` });
      expect(init?.redirect).toBe("error");
      expect(init?.method).toBe(method);
      const sent = method === "GET" ? Object.fromEntries(url.searchParams) : JSON.parse(String(init?.body));
      expect(sent).toEqual(payload);
      return slackReply({ ok: true, ...data });
    });
    const execute = createSlackConnectAction({ fetcher });
    await expect(execute(credential, { actionId, params, beforeSend: approve })).resolves.toEqual({ data: { ok: true, ...data } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    { actionId: "list_channels", field: "limit", max: 999, params: {} },
    { actionId: "search", field: "page", max: 100, params: { query: "hello" } },
  ])("enforces Slack's $actionId $field boundary before approval and dispatch", async ({ actionId, field, max, params }) => {
    const fetcher = vi.fn<typeof fetch>(async () => slackReply({ ok: true }));
    const beforeSend = vi.fn(async () => {});
    const execute = createSlackConnectAction({ fetcher });
    await expect(execute(credential, { actionId, params: { ...params, [field]: max + 1 }, beforeSend }))
      .rejects.toMatchObject({ status: 400 });
    expect(beforeSend).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    await execute(credential, { actionId, params: { ...params, [field]: max }, beforeSend });
    expect(new URL(String(fetcher.mock.calls[0]![0])).searchParams.get(field)).toBe(String(max));
  });

  it.each([
    { thread_ts: null }, { thread_ts: "" }, { thread_ts: 123.456 }, { thread_ts: "123" },
    { thread_ts: "123.123456789" }, { thread_ts: "12345678901234567.1" },
    { threadTs: "123.456" }, { ts: "123.456" },
  ])("rejects an invalid reply target before dispatch (%j)", async target => {
    const fetcher = vi.fn<typeof fetch>(async () => slackReply({ ok: true }));
    const beforeSend = vi.fn(async () => {});
    const execute = createSlackConnectAction({ fetcher });
    await expect(execute(credential, {
      actionId: "send_message", params: { channel: "C42", text: "reply", ...target }, beforeSend,
    })).rejects.toMatchObject({ status: 400 });
    expect(beforeSend).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("honors denied approval and missing scopes without any side effect", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const execute = createSlackConnectAction({ fetcher });
    const input = { actionId: "send_message", params: { channel: "C42", text: "hello" },
      beforeSend: async () => { throw new Error("approval denied"); } };
    await expect(execute(credential, input)).rejects.toThrow("approval denied");
    await expect(execute({ ...credential, scopes: ["search:read"] }, input)).rejects.toMatchObject({ status: 403 });
    await expect(execute({ ...credential, scopes: ["search:read"] }, {
      actionId: "list_replies", params: { channel: "C42", ts: "123.456" },
    })).rejects.toMatchObject({ status: 403 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([["channel_not_found", 404], ["missing_scope", 403], ["ratelimited", 429], ["fatal_error", 502]])(
    "surfaces HTTP 200 / ok:false %s as a safe failure", async (error, status) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(slackReply({ ok: false, error, needed: "secret metadata" }));
      await expect(createSlackConnectAction({ fetcher })(credential, {
        actionId: "send_message", params: { channel: "C42", text: "hello" },
      })).rejects.toMatchObject({ status, message: "Integration unavailable" });
    },
  );
});
