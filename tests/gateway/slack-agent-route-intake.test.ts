import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatAgentStore } from "../../packages/gateway/src/chat/agent-store.js";
import type { ChatDatabase } from "../../packages/gateway/src/chat/database.js";
import { bootstrapChatSharing } from "../../packages/gateway/src/chat/sharing.js";
import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { expect, it, vi } from "vitest";
import { createGithubDeveloperReviewClient } from "../../packages/gateway/src/bots/github-developer-review.js";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { createBotResourceCandidates } from "../../packages/gateway/src/bots/resource-grant-candidates.js";
import { createBotResourceGrantService } from "../../packages/gateway/src/bots/resource-grant-service.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { createSlackAgentRouteLane } from "../../packages/gateway/src/startup/slack-agent-route-lane.js";
import { createSlackOwnerClient } from "../../packages/gateway/src/startup/slack-owner-client.js";
import { registerOwnerSlack } from "../../packages/gateway/src/startup/slack-owner.js";
import { createSlackHomeTransport } from "../../packages/platform/src/slack-home-transport.js";
import { createSlackApp } from "../../packages/platform/src/slack/wiring.js";
import { loadSlackDevAgentChannels } from "../../packages/platform/src/slack/agent-channels.js";
import { encryptSlackToken } from "../../packages/platform/src/slack/security.js";
import type { SlackDatabase } from "../../packages/platform/src/slack/database.js";
import { createRealBotStateDatabase, insertChat } from "./bots/bot-state-support.js";
import { summaryRuntime } from "./slack-summary-runtime-support.js";
import { ownerRuleHarness } from "./slack-rule-tools-support.js";

it.each([false, true])("routes signed events to two private Chats (channel-wide summaries: %s)", async (channelSummary) => {
  const fixture = await createRealBotStateDatabase();
  const { db } = fixture;
  const close: Array<() => Promise<unknown> | void> = [fixture.destroy];
  try {
    const chatDb = db as unknown as Kysely<ChatDatabase>;
    const home = await mkdtemp(join(tmpdir(),"eng85-routed-intake-"));
    close.push(() => rm(home, { recursive:true, force:true }));
    const store = new ChatAgentStore({db:chatDb,homePath:home});
    await store.bootstrap();
    close.push(() => store.close());
    await bootstrapChatSharing(chatDb);
    const ownerId = "user_intake", organizationId = "org_intake", handle = "intake-dev", token = "a".repeat(64);
    const appId = "A123", teamId = "T123", senderId = "U123", machineId = "6c949f52-99a8-42eb-8a15-11bb1a045cc6";
    const dev = {ownerId,organizationId,handle,machineId,teamId,channelId:"C999",ownerSlackId:senderId};
    const channels = [
      { channelId: "C101", name: "summary", senderId, ...(channelSummary ? { channelSummary: true as const } : {}) },
      { channelId: "C102", name: "reviews", senderId },
    ];
    const agents = ["bot_1234567812345678","bot_abcdef0123456789"];
    const chats = ["chat_intake_summary","chat_intake_review"];
    const config = { appId, clientId:"123.456", clientSecret:"c".repeat(32), signingSecret:"s".repeat(32),
      tokenEncryptionKey:Buffer.alloc(32,42).toString("base64"), publicBaseUrl:"https://platform.example" };
    const api = {conversationInfo:vi.fn(async ({channelId}:{channelId:string}) => ({canAccess:true,isExternalShared:false,
      channelMetadata:{id:channelId,name:channels.find(c=>c.channelId===channelId)?.name}})),
      hasChannelMember:vi.fn(async()=>true),replies:vi.fn(),postMessage:vi.fn(),addReaction:vi.fn(),history:vi.fn(),exchangeCode:vi.fn()};
    const gateway = new Hono();
    const sendHome = createSlackHomeTransport({fetchImpl:async(url,init)=>gateway.fetch(new Request(url,init))});
    const platform = await createSlackApp({db:db as unknown as Kysely<SlackDatabase>,config,api,startCleanup:false,
      readOnlyDev:dev,agentChannels:loadSlackDevAgentChannels(JSON.stringify({teamId,ownerSlackId:senderId,channels}),dev),
      resolveActor:async()=>null,requireOrgAdmin:async()=>false,
      isCurrentMember:async()=>true,authorizeChannelBinding:async()=>false,authorizeReply:async()=>false,
      resolveDestination:async()=>({ownerId,runtimeId:machineId}), authenticateRuntime:async()=>({ownerId,runtimeId:machineId}),
      dispatch:vi.fn(),dispatchRouted:async(event,signal)=>{await sendHome({ownerId,token,origin:"https://gateway.example"},"agent-event",event,signal);} });
    close.push(platform.close);
    await platform.repository.saveInstallation({appId,teamId,organizationId,installedBy:ownerId,botUserId:"UBOT",
      encryptedBotToken:encryptSlackToken("xoxb-fixture",config.tokenEncryptionKey,appId+":"+teamId)});
    await platform.repository.createChallenge({hash:"f".repeat(64),appId,teamId,slackUserId:senderId});
    await platform.repository.completeLink({hash:"f".repeat(64),actorId:ownerId,organizationId});
    const target = {...dev, appId, botId:"bot_11111111",chatId:"chat_pilot",agentRoutes:true as const};
    const connection={handle,token,platformUrl:config.publicBaseUrl,machineId,runtimeSlot:"dev",devTarget:target};
    const slack=createSlackOwnerClient({...connection,fetchImpl:async(url,init)=>platform.routes.fetch(new Request(url,init))});
    const transact=createBotStateTransactions(new ChatRepository(chatDb));
    const isActiveManagedAgent=async(o:string,b:string)=>o===ownerId && agents.includes(b);
    const repo={repositoryId:"123",fullName:"acme/demo"};
    const github = createGithubDeveloperReviewClient({ ownerId, repository: repo, homePath: "/fixture",
      status: async () => ({ ready: true, user: "owner" }),
      async run(command, args, options) {
        if (args[0] === "auth") {
          expect([command, ...args]).toEqual(["gh", "auth", "token", "--hostname", "github.com", "--user", "owner"]);
          return { stdout: "gho_fixtureOwnerOnly12345\n", stderr: "" };
        }
        expect([command, ...args.slice(0, -1)]).toEqual(["gh", "api", "--method", "GET", "--hostname", "github.com"]);
        const endpoint = args.at(-1);
        if (endpoint === "user") return { stdout: JSON.stringify({ id: 123, login: "owner" }), stderr: "" };
        expect(endpoint).toBe("repositories/123");
        expect(options.env?.GH_TOKEN).toBe("gho_fixtureOwnerOnly12345");
        return { stdout: JSON.stringify({ id: 123, full_name: "acme/demo", permissions: { pull: true } }), stderr: "" };
      },
    });
    const lane=createSlackAgentRouteLane({platform:connection,ownerId,computerId:handle,repository:repo,transact,isActiveManagedAgent,github,listChannels:slack.listAgentRouteChannels})!;
    const worker=await createSlackMentionSummaries({db,ownerId,runtimeId:machineId,authorize:async()=>false,readThread:async()=>null,routed:lane.worker});
    close.push(worker.close);
    const bridge=registerOwnerSlack({app:gateway,ownerId,token,devTarget:target,summaries:worker,startDrain:false,authority:{authorize:vi.fn()}});
    close.push(bridge.close);
    let summaryGrant: { id: string; revision: number } | undefined;
    const openApps=()=>createBotResourceGrantService({transact,isActiveManagedAgent,providers:createBotResourceCandidates({
      runtimeOwnerId:ownerId,client:github,githubReview:repo,slackRouteChannels:lane.listChannels})});
    for (const i of [1, 0]) {
      const id = agents[i]!;
      await insertChat(db,chats[i]!,ownerId);
      await db.insertInto("bot_chat_bindings").values({owner_id:ownerId,chat_id:chats[i]!,bot_id:id,kind:"direct",created_at:new Date(),removed_at:null}).execute();
      const apps=openApps();
      if(i===1) await apps.grant(ownerId,id,(await apps.list(ownerId,id)).candidates.find(c=>c.kind==="github_repository")!.id);
      const candidates = (await apps.list(ownerId, id)).candidates;
      if (i === 1) expect(candidates.some(candidate =>
        candidate.routeKind === "review" && candidate.label.startsWith("#summary "))).toBe(!channelSummary);
      const c = candidates.find(c=>c.routeKind===(i===0?"summary":"review") && c.label.includes("#"+channels[i]!.name));
      expect(c).toBeDefined();
      const { grant } = await apps.grant(ownerId,id,c!.id);
      if (i === 0) summaryGrant = grant;
      expect((await openApps().list(ownerId,id)).grants).toHaveLength(i+1);
    }
    let eventSeconds = Math.floor(Date.now() / 1000) + 1;
    async function push(i: number, text: string, sequence = i + 1, eventFields: Record<string, unknown> = {}) {
      const ts = eventSeconds + "." + String(sequence).padStart(6, "0");
      const body=JSON.stringify({type:"event_callback",api_app_id:appId,team_id:teamId,event_id:"EvRoute" + sequence,
        event:{type:"message",channel_type:"channel",channel:channels[i]!.channelId,user:senderId,ts,text,...eventFields}});
      const timestamp=String(Math.floor(Date.now()/1000));
      const signature=createHmac("sha256",config.signingSecret).update("v0:"+timestamp+":"+body).digest("hex");
      return platform.routes.request("/webhooks/slack/events",{method:"POST",body,headers:{"x-slack-request-timestamp":timestamp,"x-slack-signature":"v0="+signature}});
    }
    api.conversationInfo.mockClear();
    api.hasChannelMember.mockClear();
    const githubCall = vi.spyOn(github, "call");
    const githubInventory = vi.spyOn(github, "inventory");
    const review = "Please review https://github.com/acme/demo/pull/1";
    const jobCount = async () => (await sql`SELECT id FROM slack_mention_summary_jobs`.execute(db)).rows.length;
    if (channelSummary) {
      const reply = { user: "U456", thread_ts: eventSeconds + ".000009" };
      const notification = { user: undefined, bot_id: "B123", subtype: "bot_message", channel_type: undefined };
      expect((await push(0, review, 9, { user: "U456" })).status).toBe(200);
      expect((await push(0, "Follow-up from a teammate.", 7, reply)).status).toBe(200);
      expect((await push(0, "Linear moved the ticket to In Progress.", 8, notification)).status).toBe(200);
      expect((await push(0, "Linear moved the ticket to In Progress.", 8, notification)).status).toBe(200);
      expect((await push(0, "An edited message", 10, { ...reply, subtype: "message_changed" })).status).toBe(200);
      expect((await push(0, "From our Slack app", 11, { ...notification, app_id: appId })).status).toBe(200);
      expect((await push(0, "From our Slack bot", 12, { ...notification, user: "UBOT" })).status).toBe(200);
      expect((await push(0, "A different channel", 13, { user: "U456", channel: "C456" })).status).toBe(200);
      expect((await push(1, review, 14, { user: "U456" })).status).toBe(200);
      expect((await push(1, review, 15, { ...notification, user: senderId })).status).toBe(200);
      expect((await push(0, "From our app profile", 16, { ...notification, bot_profile: { app_id: appId } })).status).toBe(200);
      expect((await push(0, "Explicitly marked as a private group", 17, { ...notification, channel_type: "group" })).status).toBe(200);

      const added = await sql`SELECT bot_id, chat_id, routed->>'kind' AS kind,
        envelope->>'eventId' AS event, envelope->>'userId' AS author, envelope->>'botId' AS bot
        FROM slack_mention_summary_jobs ORDER BY envelope->>'eventId'`.execute(db);
      const summary = { bot_id: agents[0], chat_id: chats[0], kind: "summary" };
      expect(added.rows).toEqual([
        { ...summary, event: "EvRoute7", author: "U456", bot: null },
        { ...summary, event: "EvRoute8", author: null, bot: "B123" },
        { ...summary, event: "EvRoute9", author: "U456", bot: null },
      ]);
      const runtime = await summaryRuntime(db, worker, ownerId, agents[0]!, "Channel update summarized.");
      close.push(runtime.close);
      await vi.waitFor(async () => {
        await worker.drain();
        const committed = await db.selectFrom("chat_messages").select("chat_id")
          .where("role", "=", "assistant").where("state", "=", "committed").execute();
        expect(committed).toEqual(Array.from({ length: 3 }, () => ({ chat_id: chats[0] })));
      }, { timeout: 15_000 });
      expect(runtime.modelRequests).toHaveLength(3);
      expect(JSON.stringify(runtime.modelRequests)).toContain("Linear moved the ticket to In Progress.");
      expect(runtime.modelRequests.every(request => !Array.isArray(request.tools) || request.tools.length === 0)).toBe(true);

      const harness = await ownerRuleHarness({ fixture, context: { enrollment: async () => undefined },
        enrollment: { access: { ownerId, botId: agents[0]!, chatId: chats[0]!, runtimeId: machineId, grantId: "a".repeat(64) },
          appId, teamId, channel: { id: "C101", name: "summary" } }, listScopedChannels: lane.listChannels });
      const instruction = "Summarize every new message in #summary immediately in English, focus on release risks.";
      const origin = await harness.turn(instruction);
      const { scopedSource } = await harness.call(origin, { operation: "list" });
      const { draft } = await harness.call(origin, { operation: "preview", sourceId: scopedSource.sourceId, ownerInstruction: instruction,
        definition: { trigger: "new_message", cadence: { kind: "immediate" }, focus: "release risks", language: "English" } });
      expect(await harness.call(await harness.turn(draft.saveCommand), { operation: "confirm", draftId: draft.draftId,
        ownerInstruction: draft.saveCommand })).toMatchObject({ saved: true });
      await harness.finish();
      eventSeconds = Math.floor(Date.now() / 1000) + 1;
      expect((await push(0, "Linear reported a rollback blocker.", 18, notification)).status).toBe(200);
      expect((await push(0, "Linear reported a rollback blocker.", 18, notification)).status).toBe(200);
      expect(await jobCount()).toBe(4);
      await vi.waitFor(async () => {
        await worker.drain();
        expect((await harness.repository.getDetailPage(harness.owner, chats[0]!, { limit: 20 }))?.messages)
          .toEqual(expect.arrayContaining([expect.objectContaining({ role: "assistant", state: "committed",
            parts: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining(`https://app.slack.com/client/${teamId}/C101/${eventSeconds}.000018`) })]) })]));
        expect(JSON.stringify(runtime.modelRequests.at(-1))).toContain("release risks");
      }, { timeout: 15_000 });
      expect(summaryGrant).toBeDefined();
      await openApps().revoke(ownerId, agents[0]!, summaryGrant!.id, summaryGrant!.revision);
      expect((await push(0, "Linear posted another update.", 19, notification)).status).toBe(200);
      expect(await jobCount()).toBe(4);
      expect(runtime.modelRequests).toHaveLength(4);
      expect(githubCall).not.toHaveBeenCalled();
      expect(api.postMessage).not.toHaveBeenCalled();
      expect(api.addReaction).not.toHaveBeenCalled();
      return;
    }
    expect((await push(1,"Please review https://github.com/other/repo/pull/1",3)).status).toBe(200);
    expect(api.conversationInfo).not.toHaveBeenCalled();
    api.hasChannelMember.mockResolvedValueOnce(false);
    expect((await push(1,review,4)).status).toBe(200);
    expect(api.hasChannelMember).toHaveBeenCalledOnce();
    expect(await jobCount()).toBe(0);
    api.conversationInfo.mockResolvedValueOnce({canAccess:false,isExternalShared:false,channelMetadata:{id:"C102",name:"reviews"}});
    expect((await push(1,review,5)).status).toBe(200);
    expect(await jobCount()).toBe(0);
    api.conversationInfo.mockRejectedValueOnce(new Error("fixture provider outage"));
    expect((await push(1,review,6)).status).toBe(503);
    expect(await jobCount()).toBe(0);
    expect(githubCall).not.toHaveBeenCalled();
    expect(githubInventory).not.toHaveBeenCalled();
    expect((await db.selectFrom("chat_runs").select("id").execute())).toEqual([]);
    expect((await push(0,"The updated QA notes are ready.")).status).toBe(200);
    expect((await push(1,review,6)).status).toBe(200);
    const membershipReads = api.hasChannelMember.mock.calls.length;
    expect((await push(1,review,6)).status).toBe(200);
    expect(api.hasChannelMember).toHaveBeenCalledTimes(membershipReads);
    const jobs=await sql`SELECT bot_id,chat_id,routed->>'kind' AS kind,routed->'github'->>'connectionId' AS connection_id FROM slack_mention_summary_jobs ORDER BY chat_id`.execute(db);
    expect(jobs.rows).toEqual([
      { bot_id: agents[1], chat_id: chats[1], kind: "review", connection_id: "github-developer:123" },
      { bot_id: agents[0], chat_id: chats[0], kind: "summary", connection_id: null },
    ]);
    expect(api.postMessage).not.toHaveBeenCalled();
    expect(api.addReaction).not.toHaveBeenCalled();
  } finally { for(const finish of close.reverse()) await finish(); }
},30000);
