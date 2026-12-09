import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sql } from "kysely";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BotToolRequestSchema } from "@matrix-os/contracts";
import { ensureBotWorkspace } from "../../../packages/gateway/src/bots/instantiation.js";
import { createBotToolDispatcher } from "../../../packages/gateway/src/bots/tool-dispatcher.js";
import { resolveBotWorkspaceRoot } from "../../../packages/gateway/src/chat/bot-workspace-root.js";
import { createRabbitActionPolicy, createRabbitPauseReader, matchesPathGlob } from "../../../packages/gateway/src/rabbits/action-policy.js";
import { createRabbitActionGate, rabbitActionsFor, rabbitActionsForApproval } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { githubApprovalPreview } from "../../../packages/gateway/src/bots/github-developer-tools.js";
import { integrationApprovalPreview } from "../../../packages/gateway/src/bots/integration-tools.js";
import { BotBrokerActionError } from "../../../packages/gateway/src/bots/broker-actions.js";
import { createGithubDeveloperService } from "../../../packages/gateway/src/bots/github-developer-service.js";
import { createRabbitHarness, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
const exec = promisify(execFile);
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const push = { capability: "github.developer", toolCallId: "call_1", args: { action: "push", path: "repo", expectedHead: "a".repeat(40) } } as never;
const commit = { capability: "github.developer", toolCallId: "call_2", args: { action: "commit", path: "repo", expectedHead: "a".repeat(40), files: ["a.ts"], message: "m" } } as never;
const write = (relPath: string) => ({ capability: "artifact.write", toolCallId: "call_3", args: { relPath, content: "x", mimeType: "text/plain", replace: { baseRevision: 1 } } }) as never;
const slackSend = { capability: "integration.call", toolCallId: "call_4", args: { service: "slack", action: "send_message", connectionId: "c", params: {} } } as never;
const bot = (botId: string) => ({ ownerId: OWNER, botId, runId: "run_1" }) as never;

describe("edit_path globs", () => {
  it.each([
    ["src/**", "src/a/b.ts", true], ["src/**", "src", false], ["**/*.md", "docs/x.md", true], ["**/*.md", "x.md", true],
    ["src/*.ts", "src/a.ts", true], ["src/*.ts", "src/a/b.ts", false], ["{docs,specs}/**", "specs/x/y.md", true], ["a.b", "axb", false],
  ])("%s matches %s: %s", (glob, path, expected) => {
    expect(matchesPathGlob(glob, path)).toBe(expected);
  });

  it("a literal path matches only itself", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z0-9_.-]{1,12}(\/[a-z0-9_.-]{1,12}){0,3}$/), fc.stringMatching(/^[a-z0-9_./-]{1,40}$/), (glob, path) => {
      expect(matchesPathGlob(glob, path)).toBe(glob === path);
    }));
  });
});

describe("rabbit action gate (FR-16 enforcement)", () => {
  it("maps tool calls onto rabbit action classes", () => {
    expect(rabbitActionsFor(push)).toEqual(["push_code"]);
    expect(rabbitActionsFor(commit)).toEqual([]);
    expect(rabbitActionsFor(write("notes/a.md"))).toEqual(["edit_path:notes/a.md"]);
    // A send checks every class the owner can name for it, so a send_message deny is never skipped.
    expect(rabbitActionsFor(slackSend)).toEqual(["send_message", "message_external"]);
    const linearComment = { capability: "integration.call", toolCallId: "call_5", args: { service: "linear", action: "comment_issue", connectionId: "c", params: {} } } as never;
    expect(rabbitActionsFor(linearComment)).toEqual(["send_message", "message_external"]);
  });

  const calendar = (action: string, params: Record<string, unknown>) =>
    ({ capability: "integration.call", args: { service: "google_calendar", action, connectionId: "c", params } }) as never;
  const MESSAGE = ["send_message", "message_external"];

  it.each([
    // An invitation, an update, a cancellation and a reply all email other people when sendUpdates is not "none".
    ["create_event_with_attendees", { summary: "Sync", attendees: [{ email: "a@example.com" }], sendUpdates: "all" }, MESSAGE],
    ["update_event_details", { eventId: "e1", summary: "Moved", sendUpdates: "all" }, MESSAGE],
    ["delete_event", { eventId: "e1", sendUpdates: "all" }, MESSAGE],
    ["respond_event", { eventId: "e1", selfEmail: "me@example.com", response: "accepted", sendUpdates: "all" }, MESSAGE],
    // Guests see an event on their own calendar even when no email is sent.
    ["create_event_with_attendees", { summary: "Sync", attendees: [{ email: "a@example.com" }], sendUpdates: "none" }, MESSAGE],
    // Shapes the gate cannot read as silent count as a message: a missing, unknown or malformed notify flag or guest list.
    ["create_event_with_attendees", { summary: "Sync" }, MESSAGE],
    ["update_event_details", { eventId: "e1", summary: "Moved", sendUpdates: "externalOnly" }, MESSAGE],
    ["update_event_details", { eventId: "e1", summary: "Moved", sendUpdates: ["none"] }, MESSAGE],
    ["create_event_with_attendees", { summary: "Sync", attendees: "a@example.com", sendUpdates: "none" }, MESSAGE],
    ["create_event", { summary: "Sync", sendNotifications: true }, MESSAGE],
    // A change that reaches nobody else is not a message.
    ["create_event_with_attendees", { summary: "Focus", sendUpdates: "none" }, []],
    ["update_event_details", { eventId: "e1", summary: "Moved", attendees: [], sendUpdates: "none" }, []],
    ["delete_event", { eventId: "e1", sendUpdates: "none" }, []],
    ["create_event", { summary: "Focus", start: "2026-12-09T09:00:00Z", end: "2026-12-09T10:00:00Z" }, []],
  ])("reads whether calendar %s with %j notifies other people", (action, params, expected) => {
    expect(rabbitActionsFor(calendar(action, params))).toEqual(expected);
  });

  it("never sends a calendar invitation once the owner denies external messages (Codex P0)", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 6);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    await sql`UPDATE rabbit_profiles SET autonomy = 'full', action_overrides = ${JSON.stringify({ message_external: { rule: "deny" } })}::jsonb
      WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true, paused: createRabbitPauseReader(harness.db) });
    const invite = calendar("create_event_with_attendees", { summary: "Sync", attendees: [{ email: "a@example.com" }], sendUpdates: "all" });
    await expect(gate.assertEffect(bot(pixel.id), invite)).rejects.toEqual(new BotBrokerActionError("denied"));
    await expect(gate.assertEffect(bot(pixel.id), calendar("delete_event", { eventId: "e1", sendUpdates: "all" }))).rejects.toEqual(new BotBrokerActionError("denied"));
    // The owner denied messages, not calendar edits: a change no one else hears about still runs.
    await expect(gate.assertEffect(bot(pixel.id), calendar("create_event_with_attendees", { summary: "Focus", sendUpdates: "none" }))).resolves.toBeUndefined();
  });

  it("refuses before any effect when the rabbit's rule is deny, and lets ask/allow through to the normal approval", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 1);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    await sql`UPDATE rabbit_profiles SET autonomy = 'act_report',
      action_overrides = ${JSON.stringify({ push_code: { rule: "deny" }, "edit_path:secrets/**": { rule: "deny" }, "edit_path:secrets/public/**": { rule: "allow" } })}::jsonb
      WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true });
    await expect(gate.assert(bot(pixel.id), push)).rejects.toEqual(new BotBrokerActionError("denied"));
    await expect(gate.assert(bot(pixel.id), write("secrets/public/key.txt"))).rejects.toEqual(new BotBrokerActionError("denied"));
    await expect(gate.assert(bot(pixel.id), write("notes/today.md"))).resolves.toBeUndefined();
    await expect(gate.assert(bot(pixel.id), commit)).resolves.toBeUndefined();
    // An unknown bot (no profile yet) falls back to ask_all: never a refusal from the gate, never an allow-skip.
    await expect(gate.assert(bot("bot_unknownunknown01"), push)).resolves.toBeUndefined();
  });

  it("holds a recursive path Deny for every file name the artifact writer accepts (Codex P0)", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 7);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    await sql`UPDATE rabbit_profiles SET autonomy = 'full', action_overrides = ${JSON.stringify({ "edit_path:secrets/**": { rule: "deny" } })}::jsonb
      WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true });
    // The request contract is the only filter on a path before the gate reads it.
    const request = (relPath: string) => BotToolRequestSchema.safeParse({ toolCallId: "call_8", capability: "artifact.write", args: { relPath, content: "x", mimeType: "text/plain" } });
    const name = fc.array(fc.constantFrom("\n", "\r", " ", " ", "\u0085", "\t", " ", "a", "Z", "7", ".", "*", "$", "😀"), { minLength: 1, maxLength: 6 }).map(chars => chars.join(""));
    const path = fc.array(name, { minLength: 1, maxLength: 3 }).map(parts => `secrets/${parts.join("/")}`).filter(relPath => request(relPath).success);
    await fc.assert(fc.asyncProperty(path, async relPath => {
      await expect(gate.assertEffect(bot(pixel.id), request(relPath).data as never)).rejects.toEqual(new BotBrokerActionError("denied"));
    }), { numRuns: 60, examples: [["secrets/key\none.txt"], ["secrets/a b/c\rd"]] });
    await expect(gate.assertEffect(bot(pixel.id), write("notes/today.md"))).resolves.toBeUndefined();
  });

  it("refuses an ask where no approval step exists, only for a bot with a rabbit profile", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 3);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    await sql`UPDATE rabbit_profiles SET autonomy = 'ask_all' WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true });
    // A file write has no owner approval step, so passing an ask through would run it unapproved.
    await expect(gate.assert(bot(pixel.id), write("notes/today.md"))).rejects.toEqual(new BotBrokerActionError("not_granted"));
    // Pushes and sends ask the owner to approve the exact call themselves, so the ask reaches that approval.
    await expect(gate.assert(bot(pixel.id), push)).resolves.toBeUndefined();
    await expect(gate.assert(bot(pixel.id), slackSend)).resolves.toBeUndefined();
    // An ask override on a path applies at any level, and only to the paths it names.
    await sql`UPDATE rabbit_profiles SET autonomy = 'full', action_overrides = ${JSON.stringify({ "edit_path:drafts/**": { rule: "ask" } })}::jsonb
      WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    await expect(gate.assert(bot(pixel.id), write("drafts/post.md"))).rejects.toEqual(new BotBrokerActionError("not_granted"));
    await expect(gate.assert(bot(pixel.id), write("notes/today.md"))).resolves.toBeUndefined();
    // A bot with no rabbit profile keeps writing files as it did before rabbits existed.
    await expect(gate.assert(bot("bot_unknownunknown01"), write("notes/today.md"))).resolves.toBeUndefined();
  });

  it("reports whether the bot has a rabbit profile along with the rule", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 4);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    const policy = createRabbitActionPolicy(harness.db);
    expect(await policy.decide({ ownerId: OWNER, botId: pixel.id, action: "push_main" })).toEqual({ rule: "ask", profiled: true });
    expect(await policy.decide({ ownerId: OWNER, botId: "bot_unknownunknown01", action: "push_main" })).toEqual({ rule: "ask", profiled: false });
    await sql`UPDATE rabbit_profiles SET archived_at = now() WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    expect(await policy.decide({ ownerId: OWNER, botId: pixel.id, action: "push_main" })).toEqual({ rule: "ask", profiled: false });
  });

  it("keeps a Deny in force when the stored overrides include a legacy path glob", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 4);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    const overrides = { push_code: { rule: "deny" }, "edit_path:archive/a,b.md": { rule: "allow" } };
    await sql`UPDATE rabbit_profiles SET autonomy = 'full', action_overrides = ${JSON.stringify(overrides)}::jsonb
      WHERE owner_id = ${OWNER} AND rabbit_id = ${pixel.id}`.execute(harness.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true });
    await expect(gate.assertEffect(bot(pixel.id), push)).rejects.toEqual(new BotBrokerActionError("denied"));
  });

  it("does nothing when rabbits are off or the run is a managed chat", async () => {
    const decide = vi.fn(async () => ({ rule: "deny" as const, profiled: true }));
    const gate = createRabbitActionGate({ decide }, { enabled: async () => false });
    await gate.assert(bot("bot_aaaaaaaaaaaaaaaa"), push);
    const on = createRabbitActionGate({ decide }, { enabled: async () => true });
    await on.assert({ ownerId: OWNER, chatId: "chat_1", runId: "run_1", kind: "managed_chat" } as never, push);
    expect(decide).not.toHaveBeenCalled();
  });

  it("treats a computer with no rabbit ledger yet as having no rabbit rules", async () => {
    const missing = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    const gate = createRabbitActionGate({ decide: vi.fn(async () => { throw missing; }) }, { enabled: async () => true });
    await expect(gate.assert(bot("bot_aaaaaaaaaaaaaaaa"), push)).resolves.toBeUndefined();
    await expect(gate.assert(bot("bot_aaaaaaaaaaaaaaaa"), write("notes/today.md"))).resolves.toBeUndefined();
  });

  it("reads pause from the profile, and counts an unreadable pause as paused", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 2);
    const profile = await (await harness.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true, paused: createRabbitPauseReader(harness.db) });
    expect(await gate.isPaused(bot(pixel.id))).toBe(false);
    const paused = await harness.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST", body: JSON.stringify({ baseRevision: profile.profile.revision }), headers: { "content-type": "application/json" } });
    expect(paused.status).toBe(200);
    expect(await gate.isPaused(bot(pixel.id))).toBe(true);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = createRabbitActionGate({ decide: vi.fn() }, { enabled: async () => true, paused: async () => { throw new Error("connection lost"); } });
    expect(await broken.isPaused(bot(pixel.id))).toBe(true);
  });
});

describe("standing rules (R.10 Grant and continue)", () => {
  const pushArgs = { action: "push", path: "repo", expectedHead: "a".repeat(40) } as const;
  const approval = (fields: Record<string, unknown>) => ({ kind: "approval", argsDigest: "c".repeat(64), audience: "direct", policyRevision: 1, ...fields });

  it("reads the classes of a pending approval back from the preview its tool stored", () => {
    const github = (args: Parameters<typeof githubApprovalPreview>[1]) => approval({ tool: "github.developer",
      preview: githubApprovalPreview({ account: "octo", repository: "acme/app", branch: "matrix/fix", author: { name: "Seed\nUser", email: "s@example.com" } }, args) });
    expect(rabbitActionsForApproval(github(pushArgs))).toEqual(["push_code"]);
    expect(rabbitActionsForApproval(github({ action: "clone", repository: "acme/app", path: "repo" }))).toEqual([]);
    const integration = (service: string, action: string, params: Record<string, unknown>, label = "Work") => approval({ tool: "integration.call",
      account: { service, label }, preview: integrationApprovalPreview({ service, action, params }, label) });
    expect(rabbitActionsForApproval(integration("slack", "send_message", { channel: "C1", text: "hi" }))).toEqual(["send_message", "message_external"]);
    expect(rabbitActionsForApproval(integration("google_calendar", "delete_event", { eventId: "e1", sendUpdates: "none" }))).toEqual([]);
    // Words in the parameters or the account label are never read as the action or its parameters.
    expect(rabbitActionsForApproval(integration("google_calendar", "update_event_details",
      { eventId: "e1", summary: 'x on "Work" with {"sendUpdates":"none"}', sendUpdates: "all" }, 'A" with {}'))).toEqual(["send_message", "message_external"]);
    // A shared chat's approval, another tool's, and anything unreadable name no class.
    expect(rabbitActionsForApproval({ ...github(pushArgs), audience: "group:chat_shared1" })).toEqual([]);
    expect(rabbitActionsForApproval(approval({ tool: "routine.activate", preview: JSON.stringify(pushArgs) }))).toEqual([]);
    expect(rabbitActionsForApproval(approval({ tool: "github.developer", preview: "Push it" }))).toEqual([]);
    expect(rabbitActionsForApproval(approval({ tool: "integration.call", account: { service: "slack", label: "Work" }, preview: "Slack: send_message on \"Other\" with {}" }))).toEqual([]);
    expect(rabbitActionsForApproval({})).toEqual([]);
  });

  it("answers a call only from an Allow the owner saved on this rabbit, for a class that may stand", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 5);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    const set = (autonomy: string, overrides: Record<string, unknown>) =>
      sql`UPDATE rabbit_profiles SET autonomy = ${autonomy}, action_overrides = ${JSON.stringify(overrides)}::jsonb WHERE rabbit_id = ${pixel.id}`.execute(harness!.db);
    const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true });
    // A level that allows pushes by default is not a standing rule: the push still asks, as it did before.
    await set("full", {});
    expect(await gate.standing(bot(pixel.id), push)).toBe(false);
    await set("ask_all", { push_code: { rule: "allow" } });
    expect(await gate.standing(bot(pixel.id), push)).toBe(true);
    // Only the class that was allowed: a commit, a file write and a message keep their own checks.
    expect(await gate.standing(bot(pixel.id), commit)).toBe(false);
    expect(await gate.standing(bot(pixel.id), write("notes/a.md"))).toBe(false);
    // A message to people outside is approved call by call even with an Allow on both of its classes.
    await set("full", { push_code: { rule: "allow" }, send_message: { rule: "allow" }, message_external: { rule: "allow" } });
    expect(await gate.standing(bot(pixel.id), slackSend)).toBe(false);
    // Another rabbit, a bot with no profile, a shared chat, a managed chat and rabbits turned off never stand.
    const scout = await harness.createAgent(OWNER, "Scout", 6);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    expect(await gate.standing(bot(scout.id), push)).toBe(false);
    expect(await gate.standing(bot("bot_unknownunknown01"), push)).toBe(false);
    expect(await gate.standing({ ownerId: OWNER, botId: pixel.id, runId: "run_1", group: { scopeId: "shared", actorId: "u" } } as never, push)).toBe(false);
    expect(await gate.standing({ ownerId: OWNER, chatId: "chat_1", runId: "run_1", kind: "managed_chat" } as never, push)).toBe(false);
    expect(await createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => false }).standing(bot(pixel.id), push)).toBe(false);
    // Damaged rules read as Deny, never as a standing Allow.
    await set("full", { push_code: { rule: "allow" }, "edit_path:archive/a,b.md": { rule: "allow" } });
    expect(await gate.standing(bot(pixel.id), push)).toBe(false);
  });

  it("lets the owner's and the organization's rules overrule a saved Allow, and says so before it is offered", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 7);
    expect((await harness.request("/api/rabbits")).status).toBe(200);
    await sql`UPDATE rabbit_profiles SET action_overrides = ${JSON.stringify({ push_code: { rule: "allow" } })}::jsonb WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const input = { ownerId: OWNER, botId: pixel.id, actions: ["push_code"] };
    const open = createRabbitActionPolicy(harness.db);
    expect(await open.standing(input)).toBe(true);
    expect(await open.grantable(input)).toBeNull();
    for (const rules of [{ orgDenies: async () => ["push_code"] }, { ownerRules: async () => ({ push_code: "ask" as const }) }]) {
      const policy = createRabbitActionPolicy(harness.db, rules);
      expect(await policy.standing(input)).toBe(false);
      expect(await policy.grantable(input)).toBe("rules");
    }
    expect(await open.grantable({ ...input, actions: [] })).toBe("unclassified");
    expect(await open.grantable({ ...input, actions: ["send_message", "message_external"] })).toBe("risky");
    expect(await open.grantable({ ...input, botId: "bot_unknownunknown01" })).toBe("rules");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = createRabbitActionGate({ decide: vi.fn(), standing: async () => { throw new Error("connection lost"); } }, { enabled: async () => true });
    expect(await broken.standing(bot(pixel.id), push)).toBe(false);
  });
});

describe("final effect guard (a Deny or Pause that lands during the tool's own work)", () => {
  it("refuses a paused rabbit as not_granted, a denied action as denied, and anything it cannot read as unavailable", async () => {
    const state = { rule: "allow" as "allow" | "deny", paused: false };
    const decide = vi.fn(async () => ({ rule: state.rule, profiled: true }));
    const gate = createRabbitActionGate({ decide }, { enabled: async () => true, paused: async () => state.paused });
    await expect(gate.assertEffect(bot("bot_aaaaaaaaaaaaaaaa"), push)).resolves.toBeUndefined();
    state.rule = "deny";
    await expect(gate.assertEffect(bot("bot_aaaaaaaaaaaaaaaa"), push)).rejects.toEqual(new BotBrokerActionError("denied"));
    // A tool that holds only the call's arguments names the capability itself; no tool call id is needed.
    await expect(gate.assertEffect(bot("bot_aaaaaaaaaaaaaaaa"), { capability: "integration.call", args: { service: "slack", action: "send_message", connectionId: "c", params: {} } }))
      .rejects.toEqual(new BotBrokerActionError("denied"));
    // Pause stops every call, including one no rule names.
    state.rule = "allow"; state.paused = true;
    await expect(gate.assertEffect(bot("bot_aaaaaaaaaaaaaaaa"), commit)).rejects.toEqual(new BotBrokerActionError("not_granted"));
    // A managed chat is not a rabbit.
    state.rule = "deny";
    await expect(gate.assertEffect({ ownerId: OWNER, chatId: "chat_1", runId: "run_1", kind: "managed_chat" } as never, push)).resolves.toBeUndefined();
    // Nothing has been dispatched when the guard runs, so a failure must be a refusal the broker can settle.
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = createRabbitActionGate({ decide }, { enabled: async () => { throw new Error("flag store lost"); } });
    await expect(broken.assertEffect(bot("bot_aaaaaaaaaaaaaaaa"), push)).rejects.toEqual(new BotBrokerActionError("unavailable"));
  });

  it.each(["pause", "deny"] as const)("reads the profile once and last, so a %s committed while the guard reads other rules still stops the effect (Codex P1)", async change => {
    harness = await createRabbitHarness();
    const h = harness;
    const pixel = await h.createAgent(OWNER, "Pixel", 8);
    const profile = await (await h.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    await sql`UPDATE rabbit_profiles SET autonomy = 'full' WHERE rabbit_id = ${pixel.id}`.execute(h.db);
    let reads = 0;
    // The owner's rules are a second read inside the guard. The owner's change commits while that read is open.
    const policy = createRabbitActionPolicy(h.db, { ownerRules: async () => {
      reads += 1;
      if (change === "pause") {
        const paused = await h.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST", body: JSON.stringify({ baseRevision: profile.profile.revision }), headers: { "content-type": "application/json" } });
        expect(paused.status).toBe(200);
      } else {
        await sql`UPDATE rabbit_profiles SET action_overrides = ${JSON.stringify({ push_code: { rule: "deny" } })}::jsonb WHERE rabbit_id = ${pixel.id}`.execute(h.db);
      }
      return {};
    } });
    const gate = createRabbitActionGate(policy, { enabled: async () => true, paused: createRabbitPauseReader(h.db) });
    await expect(gate.assertEffect(bot(pixel.id), push)).rejects.toEqual(new BotBrokerActionError(change === "pause" ? "not_granted" : "denied"));
    expect(reads).toBe(1);
  });

  it("never moves the branch when the owner's Pause is saved while a commit rechecks its file fingerprint (Codex r6 P1-2)", async () => {
    harness = await createRabbitHarness();
    const h = harness;
    const pixel = await h.createAgent(OWNER, "Pixel", 11);
    const profile = await (await h.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    const root = await mkdtemp(join(tmpdir(), "matrix-rabbit-commit-"));
    try {
      const home = join(root, "owner"), workspace = join(root, "workspace"), repo = join(workspace, "repo");
      await mkdir(home); await mkdir(repo, { recursive: true });
      await writeFile(join(home, ".gitconfig"), "[user]\n name = Owner Example\n email = owner@example.com\n");
      await exec("git", ["init", "-b", "matrix/work"], { cwd: repo });
      await exec("git", ["config", "remote.origin.url", "git@github.com:owner/private-test.git"], { cwd: repo });
      await writeFile(join(repo, "first.txt"), "first\n");
      await exec("git", ["add", "first.txt"], { cwd: repo });
      await exec("git", ["-c", "user.name=Seed", "-c", "user.email=seed@example.com", "commit", "-m", "seed"], { cwd: repo });
      const head = (await exec("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim();
      await writeFile(join(repo, "demo.txt"), "approved bytes\n");

      const gate = createRabbitActionGate(createRabbitActionPolicy(h.db), { enabled: async () => true, paused: createRabbitPauseReader(h.db) });
      let committed = false, pauses = 0;
      const commands: string[] = [];
      // The first Git command after the commit object exists is the service's fingerprint recheck: Pause lands there.
      const service = createGithubDeveloperService({ homePath: home, status: async () => ({ ready: true, user: "owner" }),
        run: async (command, args, options) => {
          commands.push(args.find(arg => ["commit-tree", "update-ref", "reset"].includes(arg)) ?? "read");
          if (committed && pauses === 0) {
            pauses += 1;
            const paused = await h.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST", body: JSON.stringify({ baseRevision: profile.profile.revision }), headers: { "content-type": "application/json" } });
            expect(paused.status).toBe(200);
          }
          const result = await exec(command, args, options);
          if (args.includes("commit-tree")) committed = true;
          return result;
        } });
      try {
        const request = { capability: "github.developer", toolCallId: "call_7", args: { action: "commit", path: "repo", expectedHead: head, files: ["demo.txt"], message: "approved" } } as const;
        const plan = await service.inspect(workspace, request.args, new AbortController().signal);
        await expect(service.execute(workspace, request.args, new AbortController().signal,
          { plan, assertCurrent: () => gate.assertEffect(bot(pixel.id), request as never) })).rejects.toEqual(new BotBrokerActionError("not_granted"));
        expect(pauses).toBe(1);
        expect(commands).toContain("commit-tree");
        expect(commands).not.toContain("update-ref");
        expect((await exec("git", ["rev-parse", "HEAD"], { cwd: repo })).stdout.trim()).toBe(head);
      } finally { await service.close(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("answers pause and every rule of a call from one profile row", async () => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 9);
    const profile = await (await harness.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    await sql`UPDATE rabbit_profiles SET autonomy = 'ask_risky', action_overrides = ${JSON.stringify({ send_message: { rule: "deny" } })}::jsonb
      WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const policy = createRabbitActionPolicy(harness.db);
    const input = { ownerId: OWNER, botId: pixel.id, actions: ["send_message", "message_external", "push_code"] };
    expect(await policy.snapshot(input)).toEqual({ paused: false, profiled: true, rules: ["deny", "ask", "allow"] });
    const paused = await harness.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST", body: JSON.stringify({ baseRevision: profile.profile.revision }), headers: { "content-type": "application/json" } });
    expect(paused.status).toBe(200);
    expect(await policy.snapshot(input)).toMatchObject({ paused: true, profiled: true });
    // A bot with no rabbit profile is never paused and only has the ask_all fallback.
    expect(await policy.snapshot({ ...input, botId: "bot_unknownunknown01" })).toEqual({ paused: false, profiled: false, rules: ["ask", "ask", "ask"] });
  });

  it.each(["deny", "pause"] as const)("never publishes a staged file when the owner's %s is saved while the dispatcher is staging it", async change => {
    harness = await createRabbitHarness();
    const pixel = await harness.createAgent(OWNER, "Pixel", 5);
    const profile = await (await harness.request(`/api/rabbits/${pixel.id}/profile`)).json() as { profile: { revision: number } };
    await sql`UPDATE rabbit_profiles SET autonomy = 'full' WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
    const home = await mkdtemp(join(tmpdir(), "matrix-rabbit-effect-"));
    try {
      await ensureBotWorkspace(home, pixel.id);
      const root = await resolveBotWorkspaceRoot({ homePath: home, owner: { type: "personal", ownerId: OWNER }, ref: { kind: "bot_workspace", botId: pixel.id } });
      const binding = { ownerId: OWNER, botId: pixel.id, chatId: "chat_1", runId: "run_1", taskId: "task_1", rootFingerprint: root.fingerprint,
        capabilities: ["artifact.write"], requestClass: "interactive" } as never;
      const gate = createRabbitActionGate(createRabbitActionPolicy(harness.db), { enabled: async () => true, paused: createRabbitPauseReader(harness.db) });
      let entered!: () => void, release!: () => void;
      const staged = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
      // The dispatcher's source recheck runs once the file is staged, so holding it holds the real write right there.
      const tools = createBotToolDispatcher({ homePath: home, assertSource: async () => { entered(); await held; },
        assertEffect: (bound, request) => gate.assertEffect(bound, request) });
      const save = { capability: "artifact.write", toolCallId: "call_6", args: { relPath: "notes/today.md", content: "rabbit bytes", mimeType: "text/markdown" } } as never;
      // The checks before the dispatcher (broker, startup wrapper) pass: nothing is denied or paused yet.
      await expect(gate.assertEffect(binding, save)).resolves.toBeUndefined();
      const saving = tools.dispatch(binding, save, new AbortController().signal);
      await staged;
      try {
        expect(await readdir(join(root.primaryWorkspaceRoot, ".bot-save"))).toHaveLength(1);
        if (change === "deny") {
          await sql`UPDATE rabbit_profiles SET action_overrides = ${JSON.stringify({ "edit_path:notes/**": { rule: "deny" } })}::jsonb WHERE rabbit_id = ${pixel.id}`.execute(harness.db);
        } else {
          const paused = await harness.request(`/api/rabbits/${pixel.id}/pause`, { method: "POST", body: JSON.stringify({ baseRevision: profile.profile.revision }), headers: { "content-type": "application/json" } });
          expect(paused.status).toBe(200);
        }
      } finally { release(); }
      await expect(saving).rejects.toEqual(new BotBrokerActionError(change === "deny" ? "denied" : "not_granted"));
      await expect(readFile(join(root.primaryWorkspaceRoot, "notes", "today.md"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(join(root.primaryWorkspaceRoot, ".bot-save"))).toEqual([]);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});
