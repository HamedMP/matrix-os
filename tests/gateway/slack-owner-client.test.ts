import { createHmac } from "node:crypto";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { bootstrapSlackDatabase, type SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { SlackRepository } from "../../packages/platform/src/slack/repository.js";
import { createSlackAppRoutes } from "../../packages/platform/src/slack/routes.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import {describe,it,expect,vi} from "vitest";
import {createSlackOwnerClient} from "../../packages/gateway/src/startup/slack-owner-client.js";
describe("Slack owner client",()=>{
  const envelope={event:{teamId:"T123",eventId:"Ev123"}} as never;
  it("rejects remote plaintext origins before any bearer token can be sent",()=>{
    const fetchImpl=vi.fn();
    for(const platformUrl of ["http://platform.example", "http://10.0.0.2", "http://localhost.example", "http://127.0.0.1.example"]){
      expect(()=>createSlackOwnerClient({platformUrl,handle:"alice",token:"a".repeat(64),fetchImpl})).toThrow("Slack transport unavailable");
    }
    for(const platformUrl of ["http://localhost:9000", "http://127.0.0.1:9000", "http://[::1]:9000", "https://platform.example"]){
      expect(()=>createSlackOwnerClient({platformUrl,handle:"alice",token:"a".repeat(64),fetchImpl})).not.toThrow();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("preserves the strict boolean access request and opts into bounded channel metadata separately", async () => {
    const access = { ownerId: "user_owner", runtimeId: "runtime_preview", botId: "bot_12345678",
      chatId: "chat_12345678", grantId: "a".repeat(64) };
    const signal = AbortSignal.timeout(5_000);
    const fetchImpl = vi.fn().mockResolvedValueOnce(Response.json({ allowed: true }))
      .mockResolvedValueOnce(Response.json({ allowed: true, channel: { id: "C123", name: "tech" } }))
      .mockResolvedValueOnce(Response.json({ allowed: true }));
    const client = createSlackOwnerClient({ platformUrl: "https://platform.example", handle: "pr-3482", token: "a".repeat(64), fetchImpl });
    expect(await client.canReadThreadContext(access, signal)).toBe(true);
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).toEqual(access);
    expect(await client.readThreadContextAccess(access, signal)).toEqual({ allowed: true, channel: { id: "C123", name: "tech" } });
    expect(JSON.parse(fetchImpl.mock.calls[1]![1].body)).toEqual({ ...access, includeChannelMetadata: true });
    expect(await client.readThreadContextAccess(access, signal)).toEqual({ allowed: true });
  });

  it("uses the existing authenticated transport for a read-only workspace scope check and rejects malformed replies", async () => {
    const source = {
      ownerId: "user_owner", runtimeId: "runtime_owner", appId: "A123", teamId: "T123",
      organizationId: "org_company", installationGeneration: 2, linkCreatedAt: "2026-11-30T00:00:00.000Z",
      slackUserId: "U123", channels: [{ id: "G123", name: "release" }],
    };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ available: true, source }))
      .mockResolvedValueOnce(Response.json({ available: true, source: { ...source, channels: [{ id: "D123", name: "direct" }] } }));
    const client = createSlackOwnerClient({ platformUrl: "https://platform.example", handle: "alice", token: "a".repeat(64), fetchImpl });
    const signal = AbortSignal.timeout(5_000);
    expect(await client.discoverWorkspaceSource({ channelNames: ["release"] }, signal)).toEqual({ available: true, source });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://platform.example/internal/slack/workspace-source");
    expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { "x-matrix-handle": "alice" } });
    expect(JSON.parse(String(init?.body))).toEqual({ channelNames: ["release"] });
    expect(await client.discoverWorkspaceSource({ teamId: "T123", channelNames: ["direct"] }, signal)).toEqual({ available: false });
  });

  it("resolves a verified linked workspace through the actual Platform route and owner transport", async () => {
    const instance = await KyselyPGlite.create();
    const db = new Kysely<SlackDatabase>({ dialect: instance.dialect });
    const config = { appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32),
      tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://platform.example" };
    const token = "a".repeat(64);
    const channel = { id: "G123", name: "release" };
    const history = vi.fn();
    const postMessage = vi.fn();
    const listWorkspaceChannels = vi.fn().mockResolvedValue({ channels: [channel, { id: "C321", name: "unrequested" }] });
    const hasChannelMember = vi.fn().mockResolvedValue(true);
    await bootstrapSlackDatabase(db);
    const repository = new SlackRepository(db);
    const platform = createSlackAppRoutes({
      config, repository,
      api: { exchangeCode: vi.fn(), postMessage, replies: vi.fn(), history, addReaction: vi.fn(), listWorkspaceChannels,
        hasChannelMember, conversationInfo: vi.fn().mockResolvedValue({ canAccess: true, isExternalShared: false, workspaceChannel: channel }) },
      resolveActor: async () => null, requireOrgAdmin: async () => false, isCurrentMember: async () => true,
      authorizeChannelBinding: async () => false, resolveDestination: async () => ({ ownerId: "user_employee", runtimeId: "runtime_owner" }),
      dispatch: async () => ({ ownerId: "user_employee" }),
      authenticateRuntime: async c => c.req.header("authorization") === `Bearer ${token}` && c.req.header("x-matrix-handle") === "alice"
        ? { ownerId: "user_employee", runtimeId: "runtime_owner" } : null,
    });
    try {
      await repository.saveInstallation({ appId: "A123", teamId: "T123", organizationId: "org_company", installedBy: "user_admin", botUserId: "UBOT",
        encryptedBotToken: encryptSlackToken("xoxb-synthetic", config.tokenEncryptionKey, "A123:T123") });
      await repository.createChallenge({ hash: "f".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
      await repository.completeLink({ hash: "f".repeat(64), actorId: "user_employee", organizationId: "org_company" });
      const client = createSlackOwnerClient({ platformUrl: config.publicBaseUrl, handle: "alice", token,
        fetchImpl: async (url, init) => platform.fetch(new Request(url, init)) });
      const signal = AbortSignal.timeout(10_000);
      expect(await client.discoverWorkspaceSource({ channelNames: ["release"] }, signal)).toMatchObject({ available: true,
        source: { ownerId: "user_employee", runtimeId: "runtime_owner", teamId: "T123", slackUserId: "U123", channels: [channel] } });
      expect(hasChannelMember).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ channelId: "G123", userId: "U123" }));
      await repository.removeLink("A123", "T123", "user_employee");
      expect(await client.discoverWorkspaceSource({ channelNames: ["release"] }, signal)).toEqual({ available: false });
      expect(listWorkspaceChannels).toHaveBeenCalledOnce();
      expect(history).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      await platform.shutdownSlack();
      await db.destroy();
    }
  });

  it.each([
    { allowed: false, channel: { id: "C123", name: "tech" } },
    { allowed: true, channel: { id: "C123", name: "x".repeat(81) } },
    { allowed: true, channel: { id: "C123", name: "tech\nadmin" } },
    { allowed: true, channel: { id: "C123", name: "tech\u202E" } },
    { allowed: true, channel: { id: "C123", name: "tech", extra: true } },
  ])("rejects malformed optional channel metadata at the owner boundary: %j", async body => {
    const client = createSlackOwnerClient({ platformUrl: "https://platform.example", handle: "pr-3482", token: "a".repeat(64),
      fetchImpl: vi.fn(async () => Response.json(body)) });
    expect(await client.readThreadContextAccess({ ownerId: "user_owner", runtimeId: "runtime_preview", botId: "bot_12345678",
      chatId: "chat_12345678", grantId: "a".repeat(64) }, AbortSignal.timeout(5_000))).toEqual({ allowed: false });
  });

  it("never sends a caller-selected Slack destination or credentials in source material",async()=>{
    const fetchImpl=vi.fn().mockResolvedValue(new Response(JSON.stringify({sent:true,messageTs:"123.45"})));
    const client=createSlackOwnerClient({platformUrl:"https://platform.example",handle:"alice",token:"a".repeat(64),fetchImpl});
    expect(await client.sendReply({envelope,text:"answer"} as never)).toEqual({status:"sent",messageTs:"123.45"});
    const [url,init]=fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://platform.example/internal/slack/replies");
    expect(JSON.parse(init.body)).toEqual({teamId:"T123",eventId:"Ev123",text:"answer"});
    expect(init.redirect).toBe("error");expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("reacts only to the original receipt and never accepts a destination or emoji",async()=>{
    const fetchImpl=vi.fn().mockResolvedValue(new Response(JSON.stringify({reacted:true})));
    const client=createSlackOwnerClient({platformUrl:"https://platform.example",handle:"alice",token:"a".repeat(64),fetchImpl});
    await client.react(envelope);
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://platform.example/internal/slack/reactions");
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).toEqual({teamId:"T123",eventId:"Ev123"});
    fetchImpl.mockRejectedValue(new Error("network"));await expect(client.react(envelope)).resolves.toBeUndefined();
  });
  it("marks network outcomes uncertain and caps fetched thread context",async()=>{
    const fetchImpl=vi.fn().mockRejectedValue(new Error("network"));
    const client=createSlackOwnerClient({platformUrl:"https://platform.example",handle:"alice",token:"a".repeat(64),fetchImpl});
    expect(await client.sendReply({envelope,text:"answer"} as never)).toEqual({status:"uncertain"});
    fetchImpl.mockResolvedValue(new Response("x".repeat(20_000)));
    expect(await client.readThread(envelope)).toBeNull();
  });

  it.each(["initial_authority", "channel_metadata", "final_authority"] as const)
  ("retries only a proven no-send through the real platform route and owner client: %s", async (phase) => {
    const instance = await KyselyPGlite.create(); const db = new Kysely<SlackDatabase>({ dialect: instance.dialect });
    const clock = new Date("2026-09-30T10:00:00Z");
    const config = { appId: "A123", clientId: "123.456", clientSecret: "c".repeat(32), signingSecret: "s".repeat(32),
      tokenEncryptionKey: Buffer.alloc(32, 42).toString("base64"), publicBaseUrl: "https://platform.example" };
    const authorizeReply = vi.fn().mockResolvedValue(true);
    const api = { exchangeCode: vi.fn(), postMessage: vi.fn().mockResolvedValue({ ts: "123.999" }), replies: vi.fn(), history: vi.fn(),
      addReaction: vi.fn(), conversationInfo: vi.fn().mockResolvedValue({ isExternalShared: false, canAccess: true }) };
    await bootstrapSlackDatabase(db); const repository = new SlackRepository(db, { now: () => clock });
    const app = createSlackAppRoutes({ config, repository, api, resolveActor: async () => "user_employee",
      resolveDestination: async () => ({ ownerId: "user_employee", runtimeId: "runtime_original" }),
      requireOrgAdmin: async () => true, isCurrentMember: async () => true, authorizeChannelBinding: async () => true,
      authenticateRuntime: async () => ({ ownerId: "user_employee", runtimeId: "runtime_original" }), authorizeReply,
      dispatch: async () => ({ ownerId: "user_employee" }), now: () => clock });
    try {
      await repository.saveInstallation({ appId: "A123", teamId: "T123", organizationId: "org_company", installedBy: "user_admin", botUserId: "UBOT",
        encryptedBotToken: encryptSlackToken("xoxb-synthetic", config.tokenEncryptionKey, "A123:T123") });
      await repository.createChallenge({ hash: "f".repeat(64), appId: "A123", teamId: "T123", slackUserId: "U123" });
      await repository.completeLink({ hash: "f".repeat(64), actorId: "user_employee", organizationId: "org_company" });
      const body = JSON.stringify({ type: "event_callback", api_app_id: "A123", team_id: "T123", event_id: "Ev123",
        event: { type: "message", channel_type: "im", user: "U123", channel: "D123", text: "hello", ts: "123.456" } });
      const timestamp = String(clock.getTime() / 1000);
      expect((await app.request("/webhooks/slack/events", { method: "POST", body, headers: { "content-type": "application/json",
        "x-slack-request-timestamp": timestamp, "x-slack-signature": `v0=${createHmac("sha256", config.signingSecret).update(`v0:${timestamp}:${body}`).digest("hex")}` } })).status).toBe(200);
      const timeout = new DOMException("Synthetic read timeout", "TimeoutError");
      if (phase === "initial_authority") authorizeReply.mockRejectedValueOnce(timeout);
      if (phase === "channel_metadata") api.conversationInfo.mockRejectedValueOnce(timeout);
      if (phase === "final_authority") authorizeReply.mockResolvedValueOnce(true).mockRejectedValueOnce(timeout);
      const client = createSlackOwnerClient({ platformUrl: config.publicBaseUrl, handle: "alice", token: "a".repeat(64),
        fetchImpl: vi.fn(async (url, init) => app.request(String(url), init)) });
      const first = await client.sendReply({ envelope, text: "answer" });
      expect({ result: first, sends: api.postMessage.mock.calls.length,
        claims: await db.selectFrom("slack_reply_intents").selectAll().execute() }).toEqual({ result: { status: "retryable" }, sends: 0, claims: [] });
      expect(await client.sendReply({ envelope, text: "answer" })).toEqual({ status: "sent", messageTs: "123.999" });
      expect(await client.sendReply({ envelope, text: "answer" })).toEqual({ status: "sent", messageTs: "123.999" });
      expect(api.postMessage).toHaveBeenCalledOnce();
    } finally { await app.shutdownSlack(); await db.destroy(); }
  });
  it.each([
    [503, { error: "Try again later" }], [503, { error: "Unknown", code: "reply_not_sent" }],
    [503, { error: "Try again later", code: "reply_not_sent", extra: true }],
    [502, { error: "Try again later", code: "reply_not_sent" }], [503, { sent: true, messageTs: "123.999" }],
  ] as const)("does not retry an unproven no-send response: %s %j", async (status, body) => {
    const client = createSlackOwnerClient({ platformUrl: "https://platform.example", handle: "alice", token: "a".repeat(64),
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(body), { status })) });
    expect(await client.sendReply({ envelope, text: "answer" })).toEqual({ status: "uncertain" });
  });

});
