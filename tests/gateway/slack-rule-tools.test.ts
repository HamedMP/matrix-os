import { sql } from "kysely";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { SlackRuleOperation } from "@matrix-os/contracts";
import type { SlackWorkspaceSourceResponse, SlackWorkspaceSubscriptionRequest } from "@matrix-os/contracts/slack-bridge";
import { createBotBindingsRepository } from "../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotStateTransactions } from "../../packages/gateway/src/bots/events.js";
import { routeCandidates } from "../../packages/gateway/src/bots/resource-grant-candidates.js";
import { createBotResourceGrantService } from "../../packages/gateway/src/bots/resource-grant-service.js";
import { ChatAgentStore } from "../../packages/gateway/src/chat/agent-store.js";
import { createSlackAgentRouteResolver, routedSlackPublicationCurrent } from "../../packages/gateway/src/slack/agent-routes.js";
import { createBotCheckpointsRepository } from "../../packages/gateway/src/bots/repositories/checkpoints.js";
import { createBotTasksRepository } from "../../packages/gateway/src/bots/repositories/tasks.js";
import { readWorkspaceRule } from "../../packages/gateway/src/slack/workspace-rules.js";
import { createSlackMentionSummaries } from "../../packages/gateway/src/slack/mention-summary.js";
import { createBotStateDatabase, insertChat } from "./bots/bot-state-support.js";
import {
    CanonicalChatMessageSchema, SLACK_RULE_DRAFT_HEADER, SlackRuleDraftPreviewSchema, slackRuleDraftReply,
} from "@matrix-os/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownerRuleHarness } from "./slack-rule-tools-support.js";
const clean: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of clean.splice(0).reverse())
    await close(); });
const definition = { trigger: "new_message" as const, cadence: { kind: "immediate" as const }, focus: "release risks", language: "English" };
const instruction = "From now on summarize every new message in #tech immediately in English, focus on release risks.";
async function setup() { const f = await ownerRuleHarness(); clean.push(f.destroy); return f; }

it("drafts and saves against an existing Agent channel grant, fences legacy jobs, and rechecks grant revocation", async () => {
    const source = { ownerId: "user_rules", runtimeId: "preview_runtime", appId: "A123", teamId: "T123", channelId: "C123",
        name: "alert-linear-eng", installationGeneration: 3, senderId: "U123", sourceId: "e".repeat(64) };
    const when = "2036-01-02T00:00:00.000Z";
    const lookup = vi.fn(async (_signal: AbortSignal, _channelId: string) => [source]);
    const f = await ownerRuleHarness({
        context: { enrollment: async () => undefined }, listScopedChannels: lookup, now: () => new Date(when),
    });
    clean.push(f.destroy);
    const homePath = await mkdtemp(join(tmpdir(), "scoped-rule-test-"));
    const agents = new ChatAgentStore({ homePath, db: f.repository.kysely });
    clean.push(async () => { await agents.close(); await rm(homePath, { recursive: true, force: true }); });
    await agents.bootstrap();
    const transact = createBotStateTransactions(f.repository);
    const agent = await f.db.selectFrom("bot_chat_bindings").select(["bot_id", "chat_id"]).executeTakeFirstOrThrow();
    const service = createBotResourceGrantService({
        transact, providers: { list: async () => routeCandidates([source]) }, isActiveManagedAgent: async () => true,
        now: () => new Date("2036-01-01T00:00:00Z"),
    });
    const grant = async () => {
        const list = await service.list(source.ownerId, agent.bot_id);
        const option = list.candidates.find(candidate => candidate.routeKind === "summary")!;
        return (await service.grant(source.ownerId, agent.bot_id, option.id)).grant;
    };
    const assigned = await grant();
    const resolver = createSlackAgentRouteResolver({ ownerId: source.ownerId, runtimeId: source.runtimeId,
        transact, isActiveManagedAgent: async () => true });
    const whenSeconds = Date.parse(when) / 1_000;
    const resolve = (ts = `${whenSeconds + 1}.000001`) => transact(source.ownerId, tx => resolver.resolve({
        ...source, ts, threadTs: ts, eventId: "Ev123", userId: source.senderId, text: "A new release-risk alert",
    }, tx.db));
    const publication = (snapshot: NonNullable<Awaited<ReturnType<typeof resolve>>>) =>
        transact(source.ownerId, tx => routedSlackPublicationCurrent(tx.db, snapshot));
    const before = (await resolve())!;
    expect(before).toMatchObject({ routeId: assigned.id, chatId: agent.chat_id });
    const ownerInstruction = "Summarize every new message in #alert-linear-eng immediately in English, focus on release risks.";
    const origin = await f.turn(ownerInstruction);
    const list = await f.call(origin, { operation: "list" });
    expect(list.scopedSource).toMatchObject({ label: "#alert-linear-eng", sourceId: expect.stringMatching(/^slack_enrolled_/) });
    const preview = { operation: "preview" as const, sourceId: list.scopedSource.sourceId, definition, ownerInstruction };
    expect(await f.call(origin, { ...preview, definition: { ...definition, trigger: "owner_mention" } }))
        .toMatchObject({ saved: false, reason: "unsupported_scoped_rule" });
    const { draft } = await f.call(origin, preview);
    expect(draft).toMatchObject({ source: "#alert-linear-eng", destination: "This private Matrix Chat" });
    expect(draft.saveCommand).toBe(slackRuleDraftReply(draft.draftId, "save"));
    expect(await f.call(origin, { operation: "confirm", draftId: draft.draftId, ownerInstruction })).toMatchObject({ saved: false });
    const confirm = { operation: "confirm" as const, draftId: draft.draftId, ownerInstruction: draft.saveCommand };
    const approval = await f.turn(draft.saveCommand);
    lookup.mockResolvedValueOnce([{ ...source, installationGeneration: 4 }]);
    expect(await f.call(approval, confirm)).toMatchObject({ saved: false, reason: "source_unavailable" });
    expect(await f.call(approval, confirm)).toMatchObject({ saved: true, receipt: { revision: 1, source: "#alert-linear-eng" } });
    expect(lookup.mock.calls.every(([, channelId]) => channelId === source.channelId)).toBe(true);
    expect(await resolve(`${whenSeconds}.000000`)).toBeNull();
    expect(await publication(before)).toBe(false);
    const active = (await resolve())!;
    expect(active.scopedRule).toMatchObject({ revision: 1, definition });
    expect(await publication(active)).toBe(true);
    const pause = "Pause my Slack summary rule.";
    const currentRule = (await f.call(approval, { operation: "list" })).rules[0]!;
    expect(await f.call(await f.turn(pause), { operation: "pause", ruleId: currentRule.ruleId, baseRevision: 1, ownerInstruction: pause }))
        .toMatchObject({ saved: true, receipt: { state: "paused" } });
    expect(await resolve()).toBeNull();
    expect(await publication(active)).toBe(false);
    const resume = "Resume my Slack summary rule.";
    expect(await f.call(await f.turn(resume), { operation: "resume", ruleId: currentRule.ruleId, baseRevision: 2, ownerInstruction: resume }))
        .toMatchObject({ saved: true, receipt: { state: "active", revision: 3 } });
    const resumed = (await resolve())!;
    expect(await publication(resumed)).toBe(true);
    const { draft: edit } = await f.call(await f.turn(ownerInstruction), { ...preview, ruleId: currentRule.ruleId, baseRevision: 3 });
    await service.revoke(source.ownerId, agent.bot_id, assigned.id, assigned.revision);
    expect(await resolve()).toBeNull();
    expect(await publication(resumed)).toBe(false);
    const replaced = await grant();
    expect(await resolve()).toMatchObject({ routeId: replaced.id });
    expect((await resolve())?.scopedRule).toBeUndefined();
    expect(await publication(resumed)).toBe(false);
    expect(await f.call(await f.turn(edit.saveCommand), { operation: "confirm", draftId: edit.draftId, ownerInstruction: edit.saveCommand }))
        .toMatchObject({ saved: false, reason: "source_unavailable" });
    lookup.mockClear();
    await f.db.updateTable("bot_chat_bindings").set({ created_at: new Date(when) }).where("bot_id", "=", agent.bot_id).execute();
    expect(await f.call(await f.turn("List my Slack sources."), { operation: "list" })).not.toHaveProperty("scopedSource");
    expect(lookup).not.toHaveBeenCalled();
});
it("commits an exact HTTP owner standing instruction and receipt; old create cannot undo later pause", async () => {
    const f = await setup(), binding = await f.turn(instruction);
    const args = { operation: "create" as const, sourceId: f.sourceId, definition, ownerInstruction: instruction };
    const created = await f.call(binding, args);
    expect(created).toMatchObject({ saved: true, receipt: { state: "active", revision: 1, cadence: { kind: "immediate" }, language: "English" } });
    expect(await f.db.selectFrom("chat_messages").select("id").where("role", "=", "system").execute()).toHaveLength(1);
    const pause = "Please pause my Slack summary rule.";
    const second = await f.turn(pause);
    const paused = await f.call(second, { operation: "pause", ruleId: created.receipt.ruleId, baseRevision: 1, ownerInstruction: pause });
    expect(paused.receipt.state).toBe("paused");
    const replay = await f.call(binding, args);
    expect(replay).toMatchObject({ saved: false, superseded: true, current: { status: "paused", revision: 2 } });
});
it("rejects internally admitted Slack input even with an exact copy of a standing owner instruction", async () => {
    const f = await setup(), binding = await f.turn(instruction, false);
    await expect(f.tools.execute(binding, { operation: "create", sourceId: f.sourceId, definition, ownerInstruction: instruction }, AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "denied" });
});
it("allows local pause when the enrolled Slack read authority has been revoked", async () => {
    const f = await setup(), binding = await f.turn(instruction);
    const created = await f.call(binding, { operation: "create", sourceId: f.sourceId, definition, ownerInstruction: instruction });
    const pause = "Please pause my Slack summary rule.";
    const second = await f.turn(pause);
    f.revoke();
    expect(await f.call(second, { operation: "pause", ruleId: created.receipt.ruleId, baseRevision: 1, ownerInstruction: pause })).toMatchObject({ saved: true, receipt: { state: "paused" } });
});
it("deletes and explicitly recreates a new revision without replaying an old create", async () => {
    const f = await setup();
    const first = await f.turn(instruction);
    const args = { operation: "create" as const, sourceId: f.sourceId, definition, ownerInstruction: instruction };
    const created = await f.call(first, args);
    const remove = "Please delete my Slack summary rule.";
    const deletion = await f.turn(remove);
    expect(await f.call(deletion, { operation: "delete", ruleId: created.receipt.ruleId, baseRevision: 1, ownerInstruction: remove })).toMatchObject({ saved: true, receipt: { state: "deleted" } });
    expect(await f.call(first, args)).toMatchObject({ saved: false, superseded: true, current: { status: "deleted" } });
    const fresh = await f.turn(instruction);
    expect(await f.call(fresh, args)).toMatchObject({ saved: true, receipt: { ruleId: created.receipt.ruleId, revision: 3, state: "active" } });
    expect(await f.call(first, args)).toMatchObject({ saved: false, superseded: true, current: { status: "active", revision: 3 } });
});
it("asks for a fresh owner instruction when this run already consumed an imported tool result", async () => {
    const f = await setup(), binding = await f.turn(instruction);
    const task = await createBotTasksRepository(f.db).create({ ownerId: binding.ownerId, botId: binding.botId, chatId: binding.chatId, now: new Date().toISOString() });
    await createBotCheckpointsRepository(f.db).prepare({ ownerId: binding.ownerId, taskId: task.taskId, runId: binding.runId, toolCallId: "call_imported", action: { capability: "integration.call", argsHash: "a".repeat(64) }, effectClass: "read", now: new Date().toISOString() });
    expect(await f.call(binding, { operation: "create", sourceId: f.sourceId, definition, ownerInstruction: instruction })).toMatchObject({ saved: false });
    expect(await f.db.selectFrom("chat_messages").select("id").where("role", "=", "system").execute()).toHaveLength(0);
});
it("updates by CAS, resumes only future messages and keeps the exact new report focus",async()=>{
 let clock=new Date();const f=await ownerRuleHarness({now:()=>clock});clean.push(f.destroy);
 const first=await f.turn(instruction);const created=await f.call(first,{operation:"create",sourceId:f.sourceId,definition,ownerInstruction:instruction});
 clock=new Date(clock.getTime()+1000);
 const update="Update my Slack summary rule in #tech: summarize every new message immediately in English, focus on deployment blockers.";
 const updatedDefinition={...definition,focus:"deployment blockers"};
 const second=await f.turn(update);expect(await f.call(second,{operation:"update",ruleId:created.receipt.ruleId,baseRevision:1,definition:updatedDefinition,ownerInstruction:update})).toMatchObject({saved:true,receipt:{revision:2,focus:"deployment blockers"}});
 const stale=await f.turn(update);expect(await f.call(stale,{operation:"update",ruleId:created.receipt.ruleId,baseRevision:1,definition:updatedDefinition,ownerInstruction:update})).toMatchObject({saved:false,reason:"revision_conflict"});
 const pause="Please pause my Slack summary rule.";const paused=await f.turn(pause);expect(await f.call(paused,{operation:"pause",ruleId:created.receipt.ruleId,baseRevision:2,ownerInstruction:pause})).toMatchObject({saved:true,receipt:{revision:3,state:"paused"}});
 clock=new Date(clock.getTime()+1000);
 const resume="Please resume my Slack summary rule.";const resumed=await f.turn(resume);expect(await f.call(resumed,{operation:"resume",ruleId:created.receipt.ruleId,baseRevision:3,ownerInstruction:resume})).toMatchObject({saved:true,receipt:{revision:4,state:"active",focus:"deployment blockers"}});
 const {createPrivateSlackThreadContext}=await import("../../packages/gateway/src/slack/private-thread-context.js");const {createHash}=await import("node:crypto");
 const service=await createSlackMentionSummaries({db:f.db,ownerId:first.ownerId,runtimeId:"preview_runtime",now:()=>clock,authorize:async()=>true,readThread:async()=>({recipientUserId:"U123",messages:[],partial:false})});clean.push(service.close);
 const context=await createPrivateSlackThreadContext({db:f.db,ownerId:first.ownerId,runtimeId:"preview_runtime",authorize:async()=>true,onReceive:service.receive});const text="Ordinary release update";
 const envelope={ownerId:first.ownerId,botId:first.botId,chatId:first.chatId,runtimeId:"preview_runtime",grantId:"a".repeat(64),event:{appId:"A123",teamId:"T123",channelId:"C123",threadTs:"1795161600.000001",ts:`${Math.floor(clock.getTime()/1000)-10}.000001`,eventId:"EvOld",userId:"U456",text},source:{version:1 as const,ownerMention:false,textDigest:createHash("sha256").update(text).digest("hex"),proof:"b".repeat(64)}};
 const submitted:unknown[]=[];service.attach(async record=>{submitted.push(record);return {runId:"run_future"};});await context.receive(envelope);await service.drain();expect(submitted).toHaveLength(0);
 await context.receive({...envelope,event:{...envelope.event,eventId:"EvFuture",ts:`${Math.floor(clock.getTime()/1000)+1}.000001`}});await service.drain();expect(submitted).toHaveLength(1);
});

async function preview(f: Awaited<ReturnType<typeof setup>>, ownerInstruction = "Keep me posted on release risks from #tech.") {
    const binding = await f.turn(ownerInstruction);
    const args = { operation: "preview" as const, sourceId: f.sourceId, definition, ownerInstruction };
    const result = await f.call(binding, args);
    expect(result).toMatchObject({ saved: false, draft: { source: "#tech", definition, destination: "This private Matrix Chat" } });
    return { binding, args, draft: result.draft };
}

it("shows the interpreted rule in the existing Chat, then saves only on an exact new HTTP owner turn", async () => {
    const f = await setup();
    const { binding, args, draft } = await preview(f);
    expect(await f.call(binding, args)).toMatchObject({ saved: false, replayed: true, draft });
    const messages = await f.db.selectFrom("chat_messages").selectAll().where("role", "=", "system").execute();
    expect(messages).toHaveLength(1);
    const persisted = messages[0]!;
    const notice = CanonicalChatMessageSchema.parse({
        id: persisted.id, chatId: persisted.chat_id, seq: Number(persisted.seq), role: persisted.role,
        purpose: persisted.purpose, state: persisted.state, parts: persisted.parts, createdAt: new Date(persisted.created_at).toISOString(),
    });
    expect(notice).toMatchObject({ chatId: binding.chatId, purpose: "system", state: "committed" });
    const [part] = notice.parts;
    expect(part).toMatchObject({ type: "text", text: expect.stringContaining(SLACK_RULE_DRAFT_HEADER) });
    if (part?.type !== "text") throw new Error("expected the persisted Slack draft notice");
    const payload = SlackRuleDraftPreviewSchema.parse(JSON.parse(part.text.slice(SLACK_RULE_DRAFT_HEADER.length)));
    expect(payload).toMatchObject({ source: "#tech", definition });
    expect(slackRuleDraftReply(payload.draftId, "save")).toBe(draft.saveCommand);
    const confirm = { operation: "confirm" as const, draftId: draft.draftId, ownerInstruction: draft.saveCommand };
    expect(await f.call(binding, confirm)).toMatchObject({ saved: false });
    expect(await f.call(await f.turn("Looks interesting."), confirm)).toMatchObject({ saved: false });
    const internal = await f.turn(draft.saveCommand, false);
    await expect(f.tools.execute(internal, confirm, AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "denied" });
    const owner = await f.turn(draft.saveCommand);
    expect((await f.call(owner, { operation: "list" })).rules).toEqual([]);
    const saved = await f.call(owner, confirm);
    expect(saved).toMatchObject({ saved: true, receipt: { revision: 1, state: "active", source: "#tech", focus: "release risks" } });
    expect(await f.call(owner, confirm)).toMatchObject({ saved: true, replayed: true });
    expect((await f.call(owner, { operation: "list" })).rules).toHaveLength(1);
});

async function replyInRun(f: Awaited<ReturnType<typeof ownerRuleHarness>>, binding: Awaited<ReturnType<typeof f.turn>>, text: string) {
    const run = await f.db.selectFrom("chat_runs").select("turn_id").where("id", "=", binding.runId).executeTakeFirstOrThrow();
    const clientRequestId = "req_slack_same_run_save";
    const now = new Date().toISOString();
    await f.repository.beginSteer(f.owner, {
        chatId: binding.chatId, runId: binding.runId, expectedTurnId: run.turn_id, clientRequestId,
        steerId: "steer_slack_save", messageId: "msg_slack_save_followup", createdAt: now,
        parts: [{ type: "text", text }],
    });
    await f.repository.acceptSteer(f.owner, { chatId: binding.chatId, runId: binding.runId, clientRequestId, acceptedAt: now });
}

it("directs a same-run Save reply to a fresh owner turn before changing the rule", async () => {
    const f = await setup();
    const { binding, draft } = await preview(f);
    await replyInRun(f, binding, draft.saveCommand);
    const confirm = { operation: "confirm" as const, draftId: draft.draftId, ownerInstruction: draft.saveCommand };
    expect(await f.call(binding, confirm)).toMatchObject({ saved: false, reason: "fresh_owner_turn_required" });
    expect((await f.call(binding, { operation: "list" })).rules).toEqual([]);
    const fresh = await f.turn(draft.saveCommand);
    expect(await f.call(fresh, confirm)).toMatchObject({ saved: true, receipt: { revision: 1, state: "active" } });
});

it("cannot save a canceled, expired, or superseded draft", async () => {
    let clock = new Date();
    const f = await ownerRuleHarness({ now: () => clock });
    clean.push(f.destroy);
    const lateInstruction = "Create a draft for #tech reports.";
    const oldRun = await f.turn(lateInstruction);
    const first = await preview(f);
    const second = await preview(f, "Let me know every time there's a new #tech update about release risks.");
    const confirm = async (draft: typeof first.draft) => f.call(await f.turn(draft.saveCommand),
        { operation: "confirm", draftId: draft.draftId, ownerInstruction: draft.saveCommand });
    expect(await confirm(first.draft)).toMatchObject({ saved: false });
    expect(await f.call(first.binding, first.args)).toMatchObject({ saved: false, superseded: true });
    expect(await f.call(await f.turn(second.draft.cancelCommand),
        { operation: "cancel_draft", draftId: second.draft.draftId, ownerInstruction: second.draft.cancelCommand }))
        .toMatchObject({ saved: false, canceled: true });
    expect(await confirm(second.draft)).toMatchObject({ saved: false });
    expect(await f.call(oldRun, { operation: "preview", sourceId: f.sourceId, definition, ownerInstruction: lateInstruction }))
        .toMatchObject({ saved: false, superseded: true });
    const third = await preview(f);
    clock = new Date(clock.getTime() + 60 * 60_000);
    expect(await confirm(third.draft)).toMatchObject({ saved: false, reason: "draft_expired" });
    expect((await f.call(await f.turn("List Slack rules."), { operation: "list" })).rules).toEqual([]);
});

it("rechecks the exact enrollment and revision before committing a reviewed edit", async () => {
    const f = await setup();
    const created = await f.call(await f.turn(instruction), { operation: "create", sourceId: f.sourceId, definition, ownerInstruction: instruction });
    const edit = "Change the rule’s focus to open decisions.";
    const args = { operation: "preview" as const, sourceId: f.sourceId, ruleId: created.receipt.ruleId, baseRevision: 1,
        definition: { ...definition, focus: "open decisions" }, ownerInstruction: edit };
    const { draft } = await f.call(await f.turn(edit), args);
    const pause = "Please pause my Slack summary rule.";
    expect(await f.call(await f.turn(pause), { operation: "pause", ruleId: created.receipt.ruleId, baseRevision: 1,
        ownerInstruction: pause })).toMatchObject({ saved: true });
    const confirm = async (pending: typeof draft) => f.call(await f.turn(pending.saveCommand),
        { operation: "confirm", draftId: pending.draftId, ownerInstruction: pending.saveCommand });
    expect(await confirm(draft)).toMatchObject({ saved: false, reason: "revision_conflict" });
    const fresh = await f.call(await f.turn(edit), { ...args, baseRevision: 2 });
    const wrongSource = await f.turn(edit);
    await expect(f.tools.execute(wrongSource, { ...args, baseRevision: 2, sourceId: `slack_enrolled_${"0".repeat(32)}` },
        AbortSignal.timeout(5000))).rejects.toMatchObject({ code: "not_granted" });
    expect(await confirm(fresh.draft)).toMatchObject({ saved: true, receipt: { revision: 3, state: "paused", focus: "open decisions" } });
    const next = await f.call(await f.turn(edit), { ...args, baseRevision: 3, definition: { ...definition, focus: "other decisions" } });
    f.revoke();
    expect(await confirm(next.draft)).toMatchObject({ saved: false, reason: "source_unavailable" });
    expect((await f.call(await f.turn("List Slack rules."), { operation: "list" })).rules)
        .toMatchObject([{ revision: 3, status: "paused", definition: { ...definition, focus: "open decisions" } }]);
});

describe("Slack workspace scope preview", () => {
  type WorkspaceLookup = NonNullable<NonNullable<Parameters<typeof ownerRuleHarness>[0]>["workspaceSource"]>;
  type WorkspaceRegister = (input: SlackWorkspaceSubscriptionRequest, signal: AbortSignal) => Promise<boolean>;

  const ownerId = "user_rules", botId = "bot_0123456789abcdef", chatId = "chat_rules", runtimeId = "preview_runtime";
  const social = { id: "C123", name: "social" };
  const releases = { id: "G456", name: "releases" };
  const ownerInstruction = "Summarize Slack releases in every eligible channel except #social.";
  const preview = {
    operation: "preview_workspace_scope", ownerInstruction,
    selection: { kind: "all_eligible", exclude: ["social"] },
  } satisfies SlackRuleOperation;
  const unavailable = { saved: false, activationAvailable: false, reason: "workspace_scope_unavailable" };
  const source = {
    ownerId, runtimeId, appId: "A123", teamId: "T123", organizationId: "org_fixture",
    installationGeneration: 2, linkCreatedAt: "2026-11-30T03:00:00.000Z", slackUserId: "U123",
    channels: [social],
  };
  function verified(channels: typeof source.channels): SlackWorkspaceSourceResponse {
    return { available: true, source: { ...source, channels } };
  }

  async function setupWorkspaceScope(workspaceSource: WorkspaceLookup, registerWorkspaceSource?: NonNullable<Parameters<typeof ownerRuleHarness>[0]>["registerWorkspaceSource"]) {
    const fixture = await createBotStateDatabase();
    clean.push(fixture.destroy);
    await insertChat(fixture.db, chatId, ownerId);
    await fixture.db.insertInto("bot_chat_bindings").values({
      owner_id: ownerId, bot_id: botId, chat_id: chatId, kind: "direct", created_at: new Date(), removed_at: null,
    }).execute();
    return ownerRuleHarness({ fixture, workspaceSource, registerWorkspaceSource });
  }

  async function draftWorkspaceRule(
    lookup = vi.fn<WorkspaceLookup>().mockResolvedValue(verified([social])),
    register = vi.fn<WorkspaceRegister>().mockResolvedValue(true),
  ) {
    const f = await setupWorkspaceScope(lookup, register);
    const { draft } = await f.call(await f.turn(ownerInstruction), { ...preview, definition });
    const save = { operation: "confirm" as const, draftId: draft.draftId, ownerInstruction: draft.saveCommand };
    return { f, lookup, register, draft, save };
  }

  it("saves a workspace rule only after its exact private owner confirmation and pauses the exact revision", async () => {
    const { f, register, draft, save } = await draftWorkspaceRule();
    expect(draft).toMatchObject({ workspaceScope: { kind: "all_eligible", exclude: [social] }, destination: "This private Matrix Chat" });
    expect(register).not.toHaveBeenCalled();
    const unrelated = await f.turn("Do not save this yet.");
    expect(await f.call(unrelated, save)).toMatchObject({ saved: false, reason: "explicit_confirmation_required" });
    expect(register).not.toHaveBeenCalled();
    const approval = await f.turn(draft.saveCommand);
    const saved = await f.call(approval, save);
    expect(saved).toMatchObject({ saved: true, receipt: { revision: 1, state: "active", destination: "This private Matrix Chat" } });
    expect(register).toHaveBeenCalledTimes(1);
    expect(await f.call(approval, save)).toMatchObject({ saved: true, replayed: true });
    expect(register).toHaveBeenCalledTimes(1);
    const read = await f.turn("Show my Slack summary rule.");
    await replyInRun(f, read, "Show its revision as well.");
    expect(await f.call(read, { operation: "get", ruleId: saved.receipt.ruleId })).toMatchObject({
      rule: { ruleId: saved.receipt.ruleId, revision: 1 },
    });
    const pause = "Please pause my Slack summary rule.";
    expect(await f.call(await f.turn(pause), { operation: "pause", ruleId: saved.receipt.ruleId,
      baseRevision: 1, ownerInstruction: pause })).toMatchObject({ saved: true, receipt: { state: "paused", revision: 2 } });
    expect(await f.call(approval, save)).toMatchObject({ saved: false, superseded: true });
    expect((await sql`SELECT status, chat_id FROM slack_workspace_summary_rules`.execute(f.db)).rows)
      .toEqual([{ status: "paused", chat_id: chatId }]);
  });

  it("never switches recipients and stops resolving a rule after its original direct binding is replaced", async () => {
    const { f, lookup, register, draft, save } = await draftWorkspaceRule();
    const saved = await f.call(await f.turn(draft.saveCommand), save);
    expect(saved).toMatchObject({ saved: true });
    const subscription = register.mock.calls[0]?.[0];
    expect(subscription).toBeDefined();
    const address = { ownerId, runtimeId, appId: source.appId, teamId: source.teamId, sourceId: subscription!.sourceId };
    expect(await readWorkspaceRule(f.db, address)).toMatchObject({ ruleId: saved.receipt.ruleId, chatId });
    const otherBot = "bot_abcdef1234567890", otherChat = "chat_different";
    await insertChat(f.db, otherChat, ownerId);
    await f.db.insertInto("bot_chat_bindings").values({
      owner_id: ownerId, bot_id: otherBot, chat_id: otherChat, kind: "direct", created_at: new Date(), removed_at: null,
    }).execute();
    const other = await ownerRuleHarness({ fixture: f, workspaceSource: lookup, registerWorkspaceSource: register, enrollment: {
      access: { ownerId, chatId: otherChat, botId: otherBot, runtimeId, grantId: "b".repeat(64) },
      appId: source.appId, teamId: source.teamId, channel: social,
    } });
    expect(await other.call(await other.turn(ownerInstruction), { ...preview, definition }))
      .toMatchObject({ saved: false, reason: "workspace_already_subscribed" });
    expect(register).toHaveBeenCalledTimes(1);
    await f.db.transaction().execute(async tx => {
      await tx.updateTable("bot_chat_bindings").set({ removed_at: new Date() }).where("chat_id", "=", chatId).execute();
      await createBotBindingsRepository(tx).bindDirect({ ownerId, botId, chatId, now: new Date(Date.now() + 1000).toISOString() });
    });
    expect(await readWorkspaceRule(f.db, address)).toBeNull();
    const { draft: replacement } = await other.call(await other.turn(ownerInstruction), { ...preview, definition });
    expect(await readWorkspaceRule(f.db, address)).toBeNull();
    expect(await other.call(await other.turn(replacement.saveCommand), { operation: "confirm", draftId: replacement.draftId,
      ownerInstruction: replacement.saveCommand })).toMatchObject({ saved: true, receipt: { revision: 2 } });
    expect(await readWorkspaceRule(f.db, address)).toMatchObject({ botId: otherBot, chatId: otherChat, revision: 2 });
  });

  it.each([[false, true], [true, false]])("only a newer HTTP owner turn supersedes an approved save (HTTP: %s)", async (http, shouldSave) => {
    const { f, register, draft, save } = await draftWorkspaceRule(undefined, vi.fn<WorkspaceRegister>());
    const approval = await f.turn(draft.saveCommand);
    register.mockImplementationOnce(async () => { await f.turn(draft.cancelCommand, http); return true; });
    const answer = await f.call(approval, save);
    expect(answer).toMatchObject({ saved: shouldSave });
    expect((await sql`SELECT rule_id FROM slack_workspace_summary_rules`.execute(f.db)).rows).toHaveLength(shouldSave ? 1 : 0);
  });

  it("requires the same workspace and channel on save and leaves the draft retryable after registration fails", async () => {
    const register = vi.fn<WorkspaceRegister>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const lookup = vi.fn<WorkspaceLookup>().mockResolvedValueOnce(verified([social]))
      .mockResolvedValueOnce(verified([{ ...social, id: "C999" }])).mockResolvedValue(verified([social]));
    const { f, draft, save } = await draftWorkspaceRule(lookup, register);
    expect(await f.call(await f.turn(draft.saveCommand), save)).toMatchObject({ saved: false, reason: "source_unavailable" });
    expect(register).not.toHaveBeenCalled();
    expect(await f.call(await f.turn(draft.saveCommand), save)).toMatchObject({ saved: false, reason: "source_unavailable" });
    expect((await sql`SELECT rule_id FROM slack_workspace_summary_rules`.execute(f.db)).rows).toEqual([]);
    expect(await f.call(await f.turn(draft.saveCommand), save)).toMatchObject({ saved: true });
  });

  it("checks exact exclusions and named channels through the existing native tool without creating standing work", async () => {
    const lookup = vi.fn<WorkspaceLookup>()
      .mockResolvedValueOnce(verified([social]))
      .mockResolvedValueOnce(verified([releases]))
      .mockResolvedValueOnce(verified([]));
    const f = await setupWorkspaceScope(lookup);
    const service = await createSlackMentionSummaries({
      db: f.db, ownerId, runtimeId, authorize: async () => false, readThread: async () => null,
    });
    clean.push(service.close);

    expect(await f.call(await f.turn(ownerInstruction), preview)).toEqual({
      saved: false, activationAvailable: false,
      scope: { kind: "all_eligible", exclude: [social] }, destination: "This private Matrix Chat",
    });
    const selectedInstruction = "Summarize only #releases in Slack workspace T123.";
    expect(await f.call(await f.turn(selectedInstruction), {
      operation: "preview_workspace_scope", teamId: "T123", ownerInstruction: selectedInstruction,
      selection: { kind: "selected", channels: ["releases"] },
    })).toEqual({
      saved: false, activationAvailable: false,
      scope: { kind: "selected", channels: [releases] }, destination: "This private Matrix Chat",
    });
    const workspaceInstruction = "Summarize all eligible channels.";
    expect(await f.call(await f.turn(workspaceInstruction), {
      operation: "preview_workspace_scope", ownerInstruction: workspaceInstruction,
      selection: { kind: "all_eligible", exclude: [] },
    })).toMatchObject({ saved: false, activationAvailable: false, scope: { kind: "all_eligible", exclude: [] } });
    expect(lookup.mock.calls.map(([request]) => request)).toEqual([
      { channelNames: ["social"] }, { teamId: "T123", channelNames: ["releases"] }, {},
    ]);
    const { rows } = await sql`SELECT
      (SELECT count(*)::int FROM slack_summary_rules) AS rules,
      (SELECT count(*)::int FROM slack_summary_rule_drafts) AS drafts,
      (SELECT count(*)::int FROM slack_summary_rule_intents) AS intents,
      (SELECT count(*)::int FROM slack_mention_summary_jobs) AS jobs`.execute(f.db);
    expect(rows).toEqual([{ rules: 0, drafts: 0, intents: 0, jobs: 0 }]);
  });

  it("does not look up workspace metadata using internal, non-owner, imported, or mismatched input", async () => {
    const lookup = vi.fn(async () => verified([social]));
    const f = await setupWorkspaceScope(lookup);
    expect(await f.call(await f.turn(ownerInstruction, false), preview)).toEqual(unavailable);

    const ordinary = "Summarize only #social-archive.";
    const binding = await f.turn(ordinary);
    expect(await f.call(binding, preview)).toEqual(unavailable);
    expect(await f.call(binding, { ...preview, ownerInstruction: ordinary })).toEqual(unavailable);
    await expect(f.tools.execute({ ...binding, ownerId: "user_other" }, preview, AbortSignal.timeout(5000)))
      .rejects.toMatchObject({ code: "not_granted" });

    const imported = await f.turn(ownerInstruction);
    const now = new Date().toISOString();
    const task = await createBotTasksRepository(f.db).create({ ownerId, botId, chatId, now });
    await createBotCheckpointsRepository(f.db).prepare({
      ownerId, taskId: task.taskId, runId: imported.runId, toolCallId: "call_imported",
      action: { capability: "integration.call", argsHash: "a".repeat(64) }, effectClass: "read", now,
    });
    expect(await f.call(imported, preview)).toEqual(unavailable);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("withholds unverified, drifted, and ambiguous results with the same private error receipt", async () => {
    const lookup = vi.fn<WorkspaceLookup>()
      .mockResolvedValueOnce({ available: false })
      .mockResolvedValueOnce({ available: true, source: { ...source, ownerId: "user_other" } })
      .mockResolvedValueOnce({ available: true, source: { ...source, runtimeId: "other_runtime" } })
      .mockResolvedValueOnce({ available: true, source: { ...source, teamId: "T456" } })
      .mockResolvedValueOnce(verified([{ ...social, name: "social-new" }]))
      .mockResolvedValueOnce(verified([social, { id: "C456", name: "social" }]));
    const f = await setupWorkspaceScope(lookup);
    const instruction = "Summarize Slack workspace T123 except #social.";
    const binding = await f.turn(instruction);
    const request = { ...preview, teamId: "T123", ownerInstruction: instruction };
    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect(await f.call(binding, request)).toEqual(unavailable);
    }
    expect(lookup).toHaveBeenCalledTimes(6);
  });

  it("checks the original direct-chat binding again after a successful workspace lookup", async () => {
    const lookup = vi.fn<WorkspaceLookup>();
    const f = await setupWorkspaceScope(lookup);
    lookup.mockImplementation(async () => {
      await f.db.updateTable("bot_chat_bindings").set({ removed_at: new Date() })
        .where("owner_id", "=", ownerId).where("chat_id", "=", chatId).where("bot_id", "=", botId).execute();
      return verified([social]);
    });
    expect(await f.call(await f.turn(ownerInstruction), preview)).toEqual(unavailable);
    expect(lookup).toHaveBeenCalledOnce();
    expect(await f.db.selectFrom("bot_chat_bindings").select("removed_at").where("chat_id", "=", chatId).executeTakeFirstOrThrow())
      .toMatchObject({ removed_at: expect.anything() });
  });
});
