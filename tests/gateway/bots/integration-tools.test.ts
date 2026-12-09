import type { BotIntegrationClient } from "../../../packages/gateway/src/bots/integration-client.js";
import type { BotToolResult } from "@matrix-os/contracts";
import { mkdtemp, readdir, readFile, rename, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createBotWorkspace, resolveBotWorkspaceRoot } from "../../../packages/gateway/src/chat/bot-workspace-root.js";
import { Hono } from "hono";
import { createIntegrationRoutes } from "../../../packages/gateway/src/integrations/routes.js";
import { createIntegrationReadCallRoutes } from "../../../packages/gateway/src/integrations/read-call.js";
import type { PlatformDb } from "../../../packages/gateway/src/platform-db.js";
import type { PipedreamConnectClient } from "../../../packages/gateway/src/integrations/pipedream.js";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { BotToolRequestSchema, BotToolResultSchema } from "@matrix-os/contracts";
import { createBotToolDispatcher } from "../../../packages/gateway/src/bots/tool-dispatcher.js";
import { createBotConnections } from "../../../packages/gateway/src/bots/connections.js";
import { createBotAccessHandlers } from "../../../packages/gateway/src/bots/access-handlers.js";
import { BotBrokerActionError } from "../../../packages/gateway/src/bots/broker-actions.js";
import type { OwnerBotDatabase } from "../../../packages/gateway/src/bots/database.js";
import { createBotStateTransactions, type BotStateTransactions } from "../../../packages/gateway/src/bots/events.js";
import { BotIntegrationError, createBotIntegrationClient, createPlatformIntegrationTransport, type BotIntegrationConnection } from "../../../packages/gateway/src/bots/integration-client.js";
import { approvalDigest, createBotIntegrationTools, effectOf } from "../../../packages/gateway/src/bots/integration-tools.js";
import { createBotInteractionService } from "../../../packages/gateway/src/bots/interactions.js";
import { createBotRecipeCatalog, type BotRecipe } from "../../../packages/gateway/src/bots/recipe-catalog.js";
import { createBotBindingsRepository } from "../../../packages/gateway/src/bots/repositories/bindings.js";
import { createBotApprovalsRepository } from "../../../packages/gateway/src/bots/repositories/approvals.js";
import { createBotGrantsRepository } from "../../../packages/gateway/src/bots/repositories/grants.js";
import { createRabbitActionGate } from "../../../packages/gateway/src/rabbits/action-gate.js";
import { createBotTasksRepository } from "../../../packages/gateway/src/bots/repositories/tasks.js";
import type { BotRuntimeBinding } from "../../../packages/gateway/src/bots/runtime-registry.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { BOT, OTHER_OWNER, OWNER, createBotStateDatabase, insertChat } from "./bot-state-support.js";

const CHAT = "chat_integrations1";
const AT = "2026-09-28T09:00:00.000Z";
const RECIPE: BotRecipe = {
  recipeId: "mail-helper", version: "1", name: "Mail Helper", description: "Helps with mail.", instructions: "Help with mail.",
  capabilities: ["integration.inventory", "integration.call", "interaction.create"],
  integrations: [
    { service: "gmail", effects: ["read", "send"], required: true },
    { service: "google_calendar", effects: ["read"], required: false },
  ],
  output: "A reply.",
};
const WORK: BotIntegrationConnection = { connectionId: "conn_work", service: "gmail", label: "Work" };
const HOME: BotIntegrationConnection = { connectionId: "conn_home", service: "gmail", label: "Home" };

let db: Kysely<OwnerBotDatabase>;
let destroy: () => Promise<void>;
let binding: BotRuntimeBinding;
let connected: BotIntegrationConnection[];
let toolClock: Date;

beforeEach(async () => {
  ({ db, destroy } = await createBotStateDatabase());
  await insertChat(db, CHAT);
  await createBotBindingsRepository(db).bindDirect({ ownerId: OWNER, botId: BOT, chatId: CHAT, now: AT });
  const task = await createBotTasksRepository(db).create({ ownerId: OWNER, botId: BOT, chatId: CHAT, now: AT });
  binding = {
    runtimeHandle: `runtime_${"c".repeat(32)}`, executionGeneration: "1", ownerId: OWNER, botId: BOT, chatId: CHAT, taskId: task.taskId,
    runId: "run_mail1", rootFingerprint: "f".repeat(64),
    route: { api: "anthropic-messages", modelId: "claude-sonnet-5", input: ["text"], contextWindow: 200_000, maxOutputTokens: 8_192 },
    accessSourceId: "matrix_included", capabilities: ["integration.inventory", "integration.call"], requestClass: "interactive",
  };
  connected = [WORK];
  toolClock = new Date("2026-09-28T10:00:00.000Z");
});
afterEach(async () => destroy());

function fixtureTransactions(beforeTransaction?: (number: number) => Promise<void>) {
  const baseTransact = createBotStateTransactions(new ChatRepository(db as unknown as Kysely<ChatDatabase>));
  let transactions = 0;
  const transact: BotStateTransactions = async (ownerId, work) => {
    await beforeTransaction?.(++transactions);
    return baseTransact(ownerId, work);
  };
  return transact;
}

function successful(result: BotToolResult): Extract<BotToolResult, { ok: true }> {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("Expected successful tool result");
  return result;
}

function setup(call: import("vitest").Mock<BotIntegrationClient["call"]> = vi.fn<BotIntegrationClient["call"]>(async () => ({ data: { threads: [{ id: "t1", subject: "Hello" }] }, summary: "1 thread" })), beforeTransaction?: (number: number) => Promise<void>, assertSource?: (binding: BotRuntimeBinding, signal?: AbortSignal) => Promise<void>, homePath?: string, recipe = RECIPE,
  assertEffect?: Parameters<typeof createBotIntegrationTools>[0]["assertEffect"], standing?: Parameters<typeof createBotIntegrationTools>[0]["standing"],
  mailboxes?: Parameters<typeof createBotIntegrationTools>[0]["mailboxes"]) {
  const transact = fixtureTransactions(beforeTransaction);
  const client = { inventory: vi.fn(async () => connected), call,
    describe: vi.fn<BotIntegrationClient["describe"]>(async () => []),
    connect: vi.fn<BotIntegrationClient["connect"]>(async () => { throw new Error("Unexpected fixture connection"); }),
    sync: vi.fn<BotIntegrationClient["sync"]>(async () => undefined),
    callImportRead: vi.fn<BotIntegrationClient["callImportRead"]>(async () => { throw new Error("Unexpected import transport"); }),
    callAppAction: vi.fn<BotIntegrationClient["callAppAction"]>(async () => { throw new Error("Unexpected app transport"); }),
  };
  const tools = createBotIntegrationTools({
    client, transact, mailboxes, ...(homePath ? { homePath } : {}), recipes: createBotRecipeCatalog([recipe]), assertSource, ...(assertEffect ? { assertEffect } : {}), ...(standing ? { standing } : {}),
    agents: { get: vi.fn(async () => ({ id: BOT, recipeRef: { recipeId: "mail-helper", version: "1" } }) as never) },
    now: () => toolClock,
  });
  const interactions = createBotInteractionService({ transact, handlers: createBotAccessHandlers({ tools, now: () => toolClock }), now: () => toolClock });
  return { tools, client, call, interactions };
}

async function grant(connection: BotIntegrationConnection, effects: Array<"read" | "write" | "send" | "label"> = ["read", "send"]) {
  return (await createBotGrantsRepository(db).grant({
    ownerId: OWNER, botId: BOT, service: connection.service, connectionId: connection.connectionId, accountLabel: connection.label,
    effects, audience: "direct", grantedByActorId: OWNER, now: AT,
  })).grant;
}

async function pending() {
  return db.selectFrom("bot_interactions").select(["interaction_id", "kind", "payload", "status", "revision"]).orderBy("created_at").execute();
}

const read = { service: "gmail", action: "list_threads", connectionId: "conn_work", params: {} };
const send = { service: "gmail", action: "send_email", connectionId: "conn_work", params: { to: "a@example.com", subject: "Hi", body: "Hello" } };

describe("bot integration tools", () => {
  it("requires a fresh exact-message approval for the employee address", async () => {
    const execute = vi.fn().mockResolvedValue({ accepted: true });
    const address = "employee@example.org";
    const current = vi.fn().mockResolvedValue({ revision: 3, binding: { service: "gmail", send: true, address } });
    const { tools, interactions } = setup(undefined, undefined, undefined, undefined, RECIPE, undefined, undefined, { current, execute });
    const run = { ...binding, managedDefinitionRevision: 1 };
    const action = { ...send, action: "send_employee_mail", connectionId: "employee_mailbox_3" };
    await tools.call(run, action);
    const [approval] = await pending();
    expect(approval?.payload).toMatchObject({ preview: expect.stringContaining(address), audience: "direct" });
    expect(execute).not.toHaveBeenCalled();
    await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });
    await tools.call({ ...run, runId: "run_mail2" }, action);
    expect(execute).toHaveBeenCalledWith(OWNER, BOT, 3, action.params, expect.anything(), expect.any(Function));
    await tools.call(run, { ...action, params: { ...action.params, to: "changed@example.net" } });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("reports expired Gmail history without pretending the mailbox is current", async () => {
    await grant(WORK);
    const call = vi.fn(async () => { throw new BotIntegrationError("resync_required"); });
    const result = await setup(call).tools.call(binding, { ...read, action: "list_history", params: { startHistoryId: "9007199254740993" } });
    expect(result).toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("bounded resync") }] });
    expect(JSON.stringify(result)).toContain("Keep the prior checkpoint");
  });

  it.each(["existing", "reconciled"])("grants disclosed Jev labels through a %s multi-account connection choice", async (path) => {
    connected = [];
    const recipe = { ...RECIPE, integrations: [{ service: "gmail", effects: ["read", "label"], required: true }] } as BotRecipe;
    const { tools, interactions, client } = setup(undefined, undefined, undefined, undefined, recipe);
    await tools.call(binding, read);
    const [request] = await pending();
    expect(request).toMatchObject({ kind: "connect_request", payload: { access: ["read", "label"] } });
    const connections = createBotConnections({
      client: { ...client, connect: vi.fn(async () => "https://connect.example/consent"), sync: vi.fn(async () => undefined) },
      transact: createBotStateTransactions(new ChatRepository(db as unknown as Kysely<ChatDatabase>)), tools, now: () => toolClock,
    });
    if (path === "existing") connected = [WORK, HOME];
    await connections.startConnect(OWNER, CHAT, request!.interaction_id, 1);
    if (path === "reconciled") { connected = [WORK, HOME]; await connections.reconcile(OWNER); }
    const choice = (await pending()).find((item) => item.kind === "account_choice");
    expect(choice).toMatchObject({ status: "pending", payload: { access: ["read", "label"] } });
    await interactions.resolve(OWNER, CHAT, choice!.interaction_id, { kind: "account_choice", baseRevision: 1, connectionId: "conn_home" });
    expect(await createBotGrantsRepository(db).listLive({ ownerId: OWNER, botId: BOT, audience: "direct", now: AT }))
      .toEqual([expect.objectContaining({ connectionId: "conn_home", effects: ["read", "label"] })]);
  });

  it("discloses narrow labeling access and rejects an old undisclosed account choice", async () => {
    const recipe = { ...RECIPE, integrations: [{ service: "gmail", effects: ["read", "label"] as const, required: true }] };
    const { tools, interactions, call } = setup(undefined, undefined, undefined, undefined, recipe);
    await tools.ensureAccess(binding, "gmail", ["read", "label"]);
    const [choice] = await pending();
    expect(choice?.payload).toMatchObject({ access: ["read", "label"] });
    const payload = choice!.payload as { access?: string[] };
    delete payload.access;
    await db.updateTable("bot_interactions").set({ payload }).where("interaction_id", "=", choice!.interaction_id).execute();
    await expect(interactions.resolve(OWNER, CHAT, choice!.interaction_id, { kind: "account_choice", baseRevision: 1, connectionId: "conn_work" }))
      .rejects.toMatchObject({ code: "invalid_request" });
    expect(call).not.toHaveBeenCalled();
  });

  it("grants read+label without granting arbitrary Gmail writes or sending", async () => {
    const recipe = { ...RECIPE, integrations: [{ service: "gmail", effects: ["read", "label"] as const, required: true }] };
    const { tools, interactions, call } = setup(undefined, undefined, undefined, undefined, recipe);
    await tools.ensureAccess(binding, "gmail", ["read", "label"]);
    const [choice] = await pending();
    await interactions.resolve(OWNER, CHAT, choice!.interaction_id, { kind: "account_choice", baseRevision: 1, connectionId: "conn_work" });
    await expect(tools.ensureAccess(binding, "gmail", ["read", "label"])).resolves.toBeNull();
    await expect(tools.call(binding, { ...read, action: "modify_message" })).rejects.toMatchObject({ code: "denied" });
    await expect(tools.call(binding, send)).rejects.toMatchObject({ code: "denied" });
    expect(call).not.toHaveBeenCalled();
  });

  it("classifies effects from the registry", () => {
    expect(effectOf("gmail", "list_threads")).toBe("read");
    expect(effectOf("gmail", "send_email")).toBe("send");
    expect(effectOf("gmail", "no_such_action")).toBeUndefined();
  });

  it("lists what the bot may use without exposing emails", async () => {
    connected = [WORK, HOME];
    await grant(WORK);
    const result = await setup().tools.inventory(binding, {});
    expect(result).toEqual({ ok: true, content: [{ type: "text", text: [
      `Gmail (gmail): account "Work", connection conn_work, allowed: read, send`,
      "Google Calendar (google_calendar): not connected",
    ].join("\n") }] });
  });

  it("turns missing required inventory access into one actionable multi-account choice", async () => {
    connected = [WORK, HOME];
    const { tools } = setup();
    await expect(tools.inventory(binding, {})).resolves.toEqual({ ok: true, content: [{
      type: "text", text: expect.stringMatching(/asked which Gmail account.*End your turn now/),
    }] });
    await expect(tools.inventory(binding, {})).resolves.toEqual({ ok: true, content: [{
      type: "text", text: expect.stringMatching(/not answered.*End your turn now/),
    }] });
    expect(await pending()).toEqual([expect.objectContaining({
      kind: "account_choice", status: "pending",
      payload: {
        kind: "account_choice", service: "gmail", access: ["read", "send"],
        options: [
          { connectionId: WORK.connectionId, label: WORK.label },
          { connectionId: HOME.connectionId, label: HOME.label },
        ],
      },
    })]);
  });

  it("requests read only for Inbox Triage and keeps the selected Gmail account", async () => {
    connected = [WORK, HOME];
    const recipe = { ...RECIPE, integrations: [{ service: "gmail", effects: ["read"], required: true }] } as BotRecipe;
    const { tools, interactions, call } = setup(undefined, undefined, undefined, undefined, recipe);
    await tools.inventory(binding, {});
    const [choice] = await pending();
    expect(choice).toMatchObject({ payload: { service: "gmail", access: ["read"], options: [
      { connectionId: WORK.connectionId, label: WORK.label },
      { connectionId: HOME.connectionId, label: HOME.label },
    ] } });
    await interactions.resolve(OWNER, CHAT, choice!.interaction_id, {
      kind: "account_choice", baseRevision: 1, connectionId: HOME.connectionId,
    });
    expect(successful(await tools.inventory(binding, {})).content[0]?.text).toContain("connection conn_home, allowed: read");
    await tools.call(binding, { ...read, connectionId: HOME.connectionId });
    expect(call).toHaveBeenCalledWith(OWNER, expect.objectContaining({ connectionId: HOME.connectionId, read: true }), undefined);
    await expect(tools.call(binding, { ...send, connectionId: HOME.connectionId })).rejects.toMatchObject({ code: "denied" });
  });

  it("does not repeat a declined inventory request in the same task", async () => {
    connected = [WORK, HOME];
    const { tools, interactions } = setup();
    await tools.inventory(binding, {});
    const [choice] = await pending();
    await interactions.resolve(OWNER, CHAT, choice!.interaction_id, {
      kind: "account_choice", baseRevision: 1, connectionId: WORK.connectionId,
    });
    await createBotGrantsRepository(db).revoke({
      ownerId: OWNER,
      grantId: (await createBotGrantsRepository(db).listLive({ ownerId: OWNER, botId: BOT, audience: "direct", now: AT }))[0]!.grantId,
      now: toolClock.toISOString(),
    });
    await expect(tools.inventory(binding, {})).resolves.toEqual({ ok: true, content: [{
      type: "text", text: expect.stringContaining("do not ask again"),
    }] });
    expect(await pending()).toHaveLength(1);
  });

  it.each(["granted", "missing"])("continues to Gmail after Calendar is declined (%s Gmail access)", async (gmailAccess) => {
    connected = [WORK];
    if (gmailAccess === "granted") await grant(WORK, ["read"]);
    const recipe = { ...RECIPE, integrations: [
      { service: "google_calendar", effects: ["read"] as const, required: true },
      { service: "gmail", effects: ["read"] as const, required: true },
    ] };
    const { tools, interactions } = setup(undefined, undefined, undefined, undefined, recipe);
    expect(successful(await tools.inventory(binding, {})).content[0]?.text).toContain("asked to connect Google Calendar");
    const [calendar] = await pending();
    await interactions.resolve(OWNER, CHAT, calendar!.interaction_id, { kind: "connect_request", baseRevision: 1, action: "decline" });
    const result = successful(await tools.inventory(binding, {})).content[0]?.text;
    if (gmailAccess === "granted") {
      expect(result).toContain('Gmail (gmail): account "Work", connection conn_work, allowed: read');
      expect(await pending()).toHaveLength(1);
    } else {
      expect(result).toContain("asked which Gmail account");
      expect((await pending())[1]).toMatchObject({ kind: "account_choice", payload: { service: "gmail" } });
    }
    expect(successful(await tools.inventory(binding, { service: "google_calendar" })).content[0]?.text).toContain("do not ask again");
  });

  it("replaces an expired inventory choice instead of waiting forever", async () => {
    connected = [WORK, HOME];
    const { tools } = setup();
    await tools.inventory(binding, {});
    const [first] = await pending();
    await db.updateTable("bot_interactions").set({ expires_at: "2026-09-28T10:30:00.000Z" })
      .where("interaction_id", "=", first!.interaction_id).execute();
    toolClock = new Date("2026-09-28T11:00:00.000Z");
    await expect(tools.inventory(binding, {})).resolves.toEqual({ ok: true, content: [{
      type: "text", text: expect.stringContaining("asked which Gmail account"),
    }] });
    const rows = await pending();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ interaction_id: first!.interaction_id, status: "expired", revision: 2 });
    expect(rows[1]).toMatchObject({ kind: "account_choice", status: "pending" });
  });

  it.each(["revoked", "disconnected"])("does not report a %s grant as usable inventory", async (state) => {
    const existing = await grant(WORK);
    if (state === "revoked") {
      await createBotGrantsRepository(db).revoke({ ownerId: OWNER, grantId: existing.grantId, now: toolClock.toISOString() });
    } else {
      connected = [HOME];
    }
    const { tools } = setup();
    await expect(tools.inventory(binding, {})).resolves.toEqual({ ok: true, content: [{
      type: "text", text: expect.stringContaining("asked which Gmail account"),
    }] });
    const [choice] = await pending();
    expect(choice).toMatchObject({
      kind: "account_choice",
      payload: { options: state === "revoked"
        ? [{ connectionId: WORK.connectionId, label: WORK.label }]
        : [{ connectionId: HOME.connectionId, label: HOME.label }] },
    });
  });

  it("isolates another owner's grants from inventory authorization", async () => {
    await createBotGrantsRepository(db).grant({
      ownerId: OTHER_OWNER, botId: BOT, service: WORK.service, connectionId: WORK.connectionId,
      accountLabel: WORK.label, effects: ["read", "send"], audience: "direct",
      grantedByActorId: OTHER_OWNER, now: AT,
    });
    const { tools, client } = setup();
    await tools.inventory(binding, {});
    expect(client.inventory).toHaveBeenCalledExactlyOnceWith(OWNER, undefined);
    expect(await pending()).toEqual([expect.objectContaining({ kind: "account_choice", status: "pending" })]);
  });

  it("leaves optional integrations non-blocking until the bot asks for that service", async () => {
    connected = [WORK];
    await grant(WORK);
    const { tools } = setup();
    const general = await tools.inventory(binding, {});
    expect(successful(general).content.map(part => part.text).join("\n")).toContain("Google Calendar (google_calendar): not connected");
    expect(await pending()).toEqual([]);
    await tools.inventory(binding, { service: "google_calendar" });
    expect(await pending()).toEqual([expect.objectContaining({
      kind: "connect_request", payload: expect.objectContaining({ service: "google_calendar", access: ["read"] }),
    })]);
  });

  it.each([false, true])("keeps the granted immutable account through the real bot client/read route (label reused=%s)", async replaced => {
    await grant(WORK);
    const providerRead = vi.fn(async () => ({ threads: [{ id: "safe-thread" }] }));
    const selected = { id: replaced ? "conn_replacement" : WORK.connectionId, service: "gmail", account_label: WORK.label, pipedream_account_id: replaced ? "apn_replacement" : "apn_work" };
    const platformDb = { listConnectedServices: vi.fn(async () => [selected]), getUserById: vi.fn(async () => ({ pipedream_external_id: "pd_owner" })), touchServiceUsage: vi.fn() } as unknown as PlatformDb;
    const app = new Hono();
    app.get("/", c => c.json([{ id: WORK.connectionId, service: "gmail", account_label: WORK.label, status: "active" }]));
    app.route("/", createIntegrationReadCallRoutes({ db: platformDb, pipedream: { boundedGmailGet: providerRead } as unknown as PipedreamConnectClient, resolveUserId: async () => OWNER }));
    const transport = vi.fn(async (ownerId, request) => {
      expect(ownerId).toBe(OWNER);
      return app.request(request.path, { method: request.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body), signal: request.signal });
    });
    const realClient = createBotIntegrationClient(transport);
    // Inventory retains the original grant; the real read route sees the fresh
    // account list after dispatch, including a newly reused label.
    const tools = createBotIntegrationTools({
      client: realClient, transact: createBotStateTransactions(new ChatRepository(db as unknown as Kysely<ChatDatabase>)),
      recipes: createBotRecipeCatalog([RECIPE]),
      agents: { get: async () => ({ id: BOT, recipeRef: { recipeId: "mail-helper", version: "1" } }) as never }, now: () => toolClock,
    });
    if (replaced) {
      await expect(tools.call(binding, read)).rejects.toMatchObject({ code: "denied" });
      expect(providerRead).not.toHaveBeenCalled();
    } else {
      await expect(tools.call(binding, read)).resolves.toMatchObject({ ok: true });
      expect(providerRead).toHaveBeenCalledWith(expect.objectContaining({ accountId: "apn_work", externalUserId: "pd_owner", kind: "threads" }), expect.any(AbortSignal));
    }
    expect(transport).toHaveBeenCalledWith(OWNER, expect.objectContaining({ path: "/read-call", readScope: true, body: expect.objectContaining({ connectionId: WORK.connectionId, label: "Work" }) }));
  });
  it.each([false, true])("pins an approved send through the real bot client/call route (label reused=%s)", async replaced => {
    await grant(WORK);
    const providerWrite = vi.fn(async () => ({ id: "safe-message" }));
    const selected = { id: replaced ? "conn_replacement" : WORK.connectionId, service: "gmail", account_label: WORK.label, pipedream_account_id: replaced ? "apn_replacement" : "apn_work" };
    const platformDb = { listConnectedServices: vi.fn(async () => [selected]), getUserById: vi.fn(async () => ({ pipedream_external_id: "pd_owner" })), touchServiceUsage: vi.fn() } as unknown as PlatformDb;
    const app = new Hono();
    app.get("/", c => c.json([{ id: WORK.connectionId, service: "gmail", account_label: WORK.label, status: "active" }]));
    app.route("/", createIntegrationRoutes({ db: platformDb, pipedream: { proxyPost: providerWrite, getAppInfo: async () => null } as unknown as PipedreamConnectClient,
      webhookSecret: "test-secret", resolveUserId: async () => OWNER }));
    const transport = vi.fn(async (ownerId, request) => {
      expect(ownerId).toBe(OWNER);
      return app.request(request.path, { method: request.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.body), signal: request.signal });
    });
    const transact = createBotStateTransactions(new ChatRepository(db as unknown as Kysely<ChatDatabase>));
    const tools = createBotIntegrationTools({ client: createBotIntegrationClient(transport), transact, recipes: createBotRecipeCatalog([RECIPE]),
      agents: { get: async () => ({ id: BOT, recipeRef: { recipeId: "mail-helper", version: "1" } }) as never }, now: () => toolClock });
    const interactions = createBotInteractionService({ transact, handlers: createBotAccessHandlers({ tools, now: () => toolClock }), now: () => toolClock });
    await expect(tools.call(binding, send)).resolves.toMatchObject({ ok: true });
    expect(providerWrite).not.toHaveBeenCalled();
    expect(transport.mock.calls.every(([, request]) => request.path !== "/call")).toBe(true);
    const [approval] = await pending();
    await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });
    const later = { ...binding, runId: "run_mail2" };
    if (replaced) {
      await expect(tools.call(later, send)).rejects.toMatchObject({ code: "denied" });
      expect(providerWrite).not.toHaveBeenCalled();
    } else {
      await expect(tools.call(later, send)).resolves.toMatchObject({ ok: true });
      expect(providerWrite).toHaveBeenCalledOnce();
      expect(providerWrite).toHaveBeenCalledWith(expect.objectContaining({ accountId: "apn_work", externalUserId: "pd_owner" }), undefined, expect.any(AbortSignal));
      await expect(tools.call(later, send)).resolves.toMatchObject({ ok: true });
      expect(providerWrite).toHaveBeenCalledOnce();
    }
    expect(transport).toHaveBeenCalledWith(OWNER, expect.objectContaining({ path: "/call", readScope: false,
      body: expect.objectContaining({ connectionId: WORK.connectionId, label: "Work" }) }));
  });
  async function attachmentWorkspace() {
    const home = await mkdtemp(join(tmpdir(), "matrix-bot-attachment-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const path = await createBotWorkspace({ homePath: home, botId: BOT });
    const resolved = await resolveBotWorkspaceRoot({ homePath: home, owner: { type: "personal", ownerId: OWNER }, ref: { kind: "bot_workspace", botId: BOT } });
    binding = { ...binding, rootFingerprint: resolved.fingerprint };
    return { home, path };
  }
  const attachment = { service: "gmail", action: "get_attachment", connectionId: WORK.connectionId, params: { messageId: "mail_1", attachmentId: "part_1" } };

  it.each([100 * 1024, 1024 * 1024])("keeps the complete %s-byte attachment in the bound bot workspace and a small usable result", async size => {
    const { home, path } = await attachmentWorkspace();
    await grant(WORK);
    const bytes = Buffer.alloc(size, 0x81);
    const transport = vi.fn(async () => Response.json({ data: { size, data: bytes.toString("base64url") } }));
    const sent = vi.fn(createBotIntegrationClient(transport).call);
    const { tools } = setup(sent as never, undefined, undefined, home);
    const result = await tools.call(binding, attachment);
    const shown = successful(result).content.map(part => part.text).join("");
    expect(shown.length).toBeLessThan(2048);
    const reference = JSON.parse(shown);
    expect(reference).toMatchObject({ kind: "workspace_attachment", size, sha256: createHash("sha256").update(bytes).digest("hex"), untrusted: true });
    expect(reference.relPath).toMatch(/^gmail-attachment-[0-9]{2}\.bin$/);
    expect((await readFile(join(path, reference.relPath))).equals(bytes)).toBe(true);
    // Follow the reference through the same bounded dispatcher the bot can use.
    const dispatcher = createBotToolDispatcher({ homePath: home });
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < size) {
      const request = BotToolRequestSchema.parse({ toolCallId: "call_chunk", capability: "artifact.read",
        args: { relPath: reference.relPath, chunk: { offset, length: 32 * 1024, sha256: reference.sha256 } } });
      const response = BotToolResultSchema.parse((await dispatcher.dispatch(binding, request, new AbortController().signal)).result);
      expect(response.ok).toBe(true);
      if (!response.ok) throw new Error("Read failed");
      const chunk = JSON.parse(response.content.map(part => part.text).join(""));
      expect(chunk).toMatchObject({ offset, size, sha256: reference.sha256, encoding: "base64", untrusted: true });
      const data = Buffer.from(chunk.data, "base64");
      expect(data.length).toBeLessThanOrEqual(32 * 1024);
      expect(chunk.nextOffset).toBe(offset + data.length);
      expect(chunk.eof).toBe(chunk.nextOffset === size);
      chunks.push(data); offset = chunk.nextOffset;
    }
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    expect(shown).not.toContain(bytes.toString("base64url").slice(0, 100));
    expect(sent).toHaveBeenCalledExactlyOnceWith(OWNER, expect.objectContaining({ connectionId: WORK.connectionId }), undefined);
    expect(await readdir(join(path, ".bot-save"))).toEqual([]);
    // A repeated read reuses the complete owner artifact instead of filling slots.
    const repeated = await tools.call(binding, attachment);
    expect(repeated).toEqual(result);
    expect((await readdir(path)).filter(name => name.startsWith("gmail-attachment-"))).toHaveLength(1);
  });

  it.each([
    { size: 8, data: "not+base64" }, { size: 2, data: "YQ" }, { size: 1, data: "YR" },
    { size: 1024 * 1024 + 1, data: Buffer.alloc(1024 * 1024 + 1).toString("base64url") },
  ])("rejects malformed or oversized attachment payload without partial JSON or files", async payload => {
    const { home, path } = await attachmentWorkspace();
    await grant(WORK);
    const { tools } = setup(vi.fn(async () => ({ data: payload })) as never, undefined, undefined, home);
    await expect(tools.call(binding, attachment)).rejects.toMatchObject({ code: "unavailable" });
    expect(await readdir(path)).toEqual([]);
  });

  it.each(["replaced", "wrong-owner"])("rejects attachment storage after %s workspace binding", async change => {
    const { home, path } = await attachmentWorkspace();
    await grant(WORK);
    const sent = vi.fn(async () => {
      if (change === "replaced") { await rename(path, `${path}-old`); await mkdir(path); }
      return { data: { size: 1, data: "YQ" } };
    });
    // Mutation changes the actual existing root while the call is outstanding;
    // wrong-owner fingerprints are supplied before dispatch instead.
    if (change === "wrong-owner") binding = { ...binding, rootFingerprint: (await resolveBotWorkspaceRoot({ homePath: home,
      owner: { type: "personal", ownerId: "different_owner" }, ref: { kind: "bot_workspace", botId: BOT } })).fingerprint };
    const { tools } = setup(sent as never, undefined, undefined, home);
    await expect(tools.call(binding, attachment)).rejects.toMatchObject({ code: "stale_generation" });
    expect(await readdir(path)).toEqual([]);
  });

  it("rejects a linked attachment staging directory without writing outside the workspace", async () => {
    const { home, path } = await attachmentWorkspace();
    const outside = join(home, "outside"); await mkdir(outside); await symlink(outside, join(path, ".bot-save"));
    await grant(WORK);
    const { tools } = setup(vi.fn(async () => ({ data: { size: 1, data: "YQ" } })) as never, undefined, undefined, home);
    await expect(tools.call(binding, attachment)).rejects.toMatchObject({ code: "unavailable" });
    expect(await readdir(outside)).toEqual([]);
  });

  it("caps concurrently stored attachments without overwriting complete owner files", async () => {
    const { home, path } = await attachmentWorkspace();
    await grant(WORK);
    let byte = 0;
    const sent = vi.fn(async () => ({ data: { size: 1, data: Buffer.from([byte++]).toString("base64url") } }));
    const { tools } = setup(sent as never, undefined, undefined, home);
    await Promise.all(Array.from({ length: 16 }, () => tools.call(binding, attachment)));
    const files = (await readdir(path)).filter(name => name.startsWith("gmail-attachment-"));
    expect(files).toHaveLength(16);
    const before = await Promise.all(files.map(name => readFile(join(path, name))));
    await expect(tools.call(binding, attachment)).rejects.toMatchObject({ code: "unavailable" });
    expect(await Promise.all(files.map(name => readFile(join(path, name))))).toEqual(before);
    expect(await readdir(join(path, ".bot-save"))).toEqual([]);
  });

  it("fails closed when the owner workspace storage dependency is unavailable", async () => {
    await grant(WORK);
    const { tools } = setup(vi.fn(async () => ({ data: { size: 100 * 1024, data: Buffer.alloc(100 * 1024).toString("base64url") } })) as never);
    await expect(tools.call(binding, attachment)).rejects.toMatchObject({ code: "unavailable" });
  });
  it("runs a granted read through the read-only route for the grant's account", async () => {
    await grant(WORK);
    const { tools, call } = setup();
    const result = await tools.call(binding, read);
    expect(result).toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("1 thread") }] });
    expect(call).toHaveBeenCalledWith(OWNER, { service: "gmail", action: "list_threads", label: "Work", connectionId: WORK.connectionId, params: {}, read: true }, undefined);
  });

  it("refuses effects the recipe does not declare and unknown actions", async () => {
    await grant(WORK);
    await expect(setup().tools.call(binding, { ...read, service: "google_calendar", action: "create_event", connectionId: "conn_cal" }))
      .rejects.toBeInstanceOf(BotBrokerActionError);
    await expect(setup().tools.call(binding, { ...read, action: "no_such_action" })).rejects.toEqual(new BotBrokerActionError("invalid_arguments"));
  });

  it("asks the owner which account to use, once, and grants the choice", async () => {
    connected = [WORK, HOME];
    const { tools, interactions, call } = setup();
    await expect(tools.call(binding, read)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("which Gmail account") }] });
    await expect(tools.call(binding, read)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("not answered") }] });
    const [choice] = await pending();
    expect(choice).toMatchObject({ kind: "account_choice", status: "pending" });
    expect(call).not.toHaveBeenCalled();
    const resolved = await interactions.resolve(OWNER, CHAT, choice!.interaction_id, { kind: "account_choice", baseRevision: 1, connectionId: "conn_home" });
    expect(resolved.continuation?.text).toBe('Use the gmail account "Home" (connection conn_home). Its access is now available to you.');
    const grants = await createBotGrantsRepository(db).listLive({ ownerId: OWNER, botId: BOT, audience: "direct", now: AT });
    // Only what the recipe declares for the service is granted.
    expect(grants).toEqual([expect.objectContaining({ connectionId: "conn_home", accountLabel: "Home", effects: ["read", "send"] })]);
    await expect(tools.call(binding, { ...read, connectionId: "conn_home" })).resolves.toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledWith(OWNER, { service: "gmail", action: "list_threads", label: "Home", connectionId: HOME.connectionId, params: {}, read: true }, undefined);
    await expect(interactions.resolve(OWNER, CHAT, choice!.interaction_id, { kind: "account_choice", baseRevision: 2, connectionId: "conn_work" }))
      .rejects.toMatchObject({ code: "conflict" });
  });

  it("offers a single connected account for a grant without starting a new connection", async () => {
    const { tools, interactions } = setup();
    await tools.call(binding, read);
    const [choice] = await pending();
    expect(choice).toMatchObject({ kind: "account_choice", payload: { kind: "account_choice", service: "gmail", options: [{ connectionId: "conn_work", label: "Work" }] } });
    await interactions.resolve(OWNER, CHAT, choice!.interaction_id, { kind: "account_choice", baseRevision: 1, connectionId: "conn_work" });
    expect(await createBotGrantsRepository(db).findUsable({ ownerId: OWNER, botId: BOT, service: "gmail", connectionId: "conn_work", audience: "direct", effect: "read", now: AT })).toBeDefined();
  });

  it("asks to connect when nothing usable is connected, and never nags after a decline", async () => {
    connected = [];
    const { tools, interactions } = setup();
    await expect(tools.call(binding, read)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("asked to connect Gmail") }] });
    const [request] = await pending();
    expect(request).toMatchObject({ kind: "connect_request", payload: expect.objectContaining({ service: "gmail", access: ["read", "send"] }) });
    const declined = await interactions.resolve(OWNER, CHAT, request!.interaction_id, { kind: "connect_request", baseRevision: 1, action: "decline" });
    expect(declined.continuation?.text).toContain("chose not to connect gmail");
    await expect(tools.call(binding, read)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("do not ask again") }] });
    expect(await pending()).toHaveLength(1);
    await expect(interactions.resolve(OWNER, CHAT, request!.interaction_id, { kind: "connect_request", baseRevision: 2, action: "start" }))
      .rejects.toMatchObject({ code: "invalid_request" });
  });

  it("asks again when a granted account was renamed or removed", async () => {
    await grant(WORK);
    connected = [{ ...WORK, label: "Renamed" }];
    await expect(setup().tools.call(binding, read)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("which Gmail account") }] });
  });

  it("needs the owner's approval of the exact call before a send, and claims it once in a later run", async () => {
    await grant(WORK);
    const sent = vi.fn(async () => ({ data: { id: "m1" } }));
    const { tools, interactions } = setup(sent);
    const asked = await tools.call(binding, send);
    expect(asked).toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("asked to approve") }] });
    await expect(tools.call(binding, send)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("not decided") }] });
    expect(sent).not.toHaveBeenCalled();
    const [approval] = await pending();
    expect(approval).toMatchObject({ kind: "approval", payload: expect.objectContaining({ argsDigest: approvalDigest(send), account: { service: "gmail", label: "Work" } }) });
    const decided = await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });
    expect(decided.continuation?.text).toContain("Go ahead with exactly this action now.");
    // A continuation run of the same task claims it once.
    const later = { ...binding, runId: "run_mail2" };
    await expect(tools.call(later, send)).resolves.toMatchObject({ ok: true });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent).toHaveBeenCalledWith(OWNER, { service: "gmail", action: "send_email", label: "Work", connectionId: WORK.connectionId, params: send.params, read: false }, undefined);
    // The same call again needs a new approval.
    await expect(tools.call(later, send)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("asked to approve") }] });
    // Different arguments are a different action.
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for a send the owner's standing rule allows, and keeps the final effect guard", async () => {
    await grant(WORK);
    const sent = vi.fn(async () => ({ data: { id: "m1" } }));
    const state = { standing: true, refused: false };
    const guard = vi.fn(async () => { if (state.refused) throw new BotBrokerActionError("denied"); });
    const { tools } = setup(sent, undefined, undefined, undefined, RECIPE, guard, async () => state.standing);
    await expect(tools.call(binding, send)).resolves.toMatchObject({ ok: true });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await pending()).toHaveLength(0);
    // A Deny or Pause that lands meanwhile still stops the call.
    state.refused = true;
    await expect(tools.call(binding, send)).rejects.toEqual(new BotBrokerActionError("denied"));
    expect(sent).toHaveBeenCalledTimes(1);
    // Without the standing rule the same send asks, as before.
    state.standing = false; state.refused = false;
    await expect(tools.call(binding, send)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("asked to approve") }] });
    expect(sent).toHaveBeenCalledTimes(1);
    expect(await pending()).toHaveLength(1);
  });

  it("refuses to request approval for arguments the owner cannot see in full", async () => {
    await grant(WORK);
    const { tools, call } = setup();
    await expect(tools.call(binding, { ...send, params: { ...send.params, body: "a".repeat(3_100) } }))
      .rejects.toEqual(new BotBrokerActionError("invalid_arguments"));
    expect(await pending()).toEqual([]);
    expect(call).not.toHaveBeenCalled();
  });

  it("does not re-ask for an action the owner denied in this task", async () => {
    await grant(WORK);
    const { tools, interactions, call } = setup();
    await tools.call(binding, send);
    const [approval] = await pending();
    await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "deny" });
    await expect(tools.call(binding, send)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("do not ask again") }] });
    expect(await pending()).toHaveLength(1);
    expect(call).not.toHaveBeenCalled();
  });

  it("asks again after an unclaimed approval expires", async () => {
    await grant(WORK);
    const { tools } = setup();
    await tools.call(binding, send);
    const [approval] = await pending();
    await db.updateTable("bot_approvals").set({ expires_at: "2026-09-28T10:30:00.000Z" }).where("approval_id", "=", approval!.interaction_id).execute();
    await db.updateTable("bot_interactions").set({ expires_at: "2026-09-28T10:30:00.000Z" }).where("interaction_id", "=", approval!.interaction_id).execute();
    toolClock = new Date("2026-09-28T11:00:00.000Z");
    await expect(tools.call(binding, send)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("asked to approve") }] });
    expect(await pending()).toHaveLength(2);
  });

  it("refuses dispatch if the grant was revoked after the first grant lookup", async () => {
    const granted = await grant(WORK);
    const call = vi.fn(async () => ({ data: { threads: [] } }));
    const { tools } = setup(call, async (number) => {
      if (number === 2) await createBotGrantsRepository(db).revoke({ ownerId: OWNER, grantId: granted.grantId, now: AT });
    });
    await expect(tools.call(binding, read)).rejects.toEqual(new BotBrokerActionError("not_granted"));
    expect(call).not.toHaveBeenCalled();
  });

  it.each(["revoked", "revised", "expired"])("refuses a grant %s while source qualification waits", async mutation => {
    const granted = await grant(WORK);
    if (mutation === "expired") await db.updateTable("bot_grants").set({ expires_at: "2026-09-28T10:30:00.000Z" }).where("grant_id", "=", granted.grantId).execute();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let checks = 0;
    const assertSource = vi.fn(async () => { if (++checks === 1) { entered(); await held; } });
    const { tools, call } = setup(undefined, undefined, assertSource);
    const signal = new AbortController().signal;
    const result = tools.call(binding, read, signal);
    await started;
    try {
      if (mutation === "revoked") await createBotGrantsRepository(db).revoke({ ownerId: OWNER, grantId: granted.grantId, now: AT });
      else if (mutation === "revised") await createBotGrantsRepository(db).updateEffects({ ownerId: OWNER, grantId: granted.grantId, baseRevision: granted.revision, effects: ["read"], now: AT });
      else toolClock = new Date("2026-09-28T11:00:00.000Z");
    } finally { release(); }
    await expect(result).rejects.toEqual(new BotBrokerActionError("not_granted"));
    expect(signal.aborted).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });

  it("refuses expiration during source qualification under the final grant lock", async () => {
    const granted = await grant(WORK);
    await db.updateTable("bot_grants").set({ expires_at: "2026-09-28T10:30:00.000Z" }).where("grant_id", "=", granted.grantId).execute();
    let checks = 0;
    const { tools, call } = setup(undefined, undefined, async () => {
      if (++checks === 2) toolClock = new Date("2026-09-28T11:00:00.000Z");
    });
    await expect(tools.call(binding, read)).rejects.toEqual(new BotBrokerActionError("not_granted"));
    expect(call).not.toHaveBeenCalled();
  });

  it.each(["abort", "deadline"])("releases the grant lock on source-check %s even when the source ignores cancellation", async cancellation => {
    const granted = await grant(WORK);
    let entered!: () => void, checks = 0;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const { tools, call } = setup(undefined, undefined, async () => {
      if (++checks === 2) { entered(); await new Promise<void>(() => {}); }
    });
    const controller = new AbortController();
    const result = tools.call(binding, read, controller.signal);
    await started;
    if (cancellation === "abort") controller.abort();
    await expect(result).rejects.toEqual(new BotBrokerActionError("timeout"));
    await expect(createBotGrantsRepository(db).revoke({ ownerId: OWNER, grantId: granted.grantId, now: AT })).resolves.toBe(true);
    expect(call).not.toHaveBeenCalled();
  }, 12_000);

  it("invalidates an approval when the grant changed, and honors a denial", async () => {
    const granted = await grant(WORK);
    const sent = vi.fn(async () => ({ data: {} }));
    const { tools, interactions } = setup(sent);
    await tools.call(binding, send);
    const [approval] = await pending();
    await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });
    await createBotGrantsRepository(db).updateEffects({ ownerId: OWNER, grantId: granted.grantId, baseRevision: granted.revision, effects: ["read", "send"], now: AT });
    await expect(tools.call(binding, send)).resolves.toEqual({ ok: true, content: [{ type: "text", text: expect.stringContaining("asked to approve") }] });
    expect(sent).not.toHaveBeenCalled();
    const [, second] = await pending();
    const denied = await interactions.resolve(OWNER, CHAT, second!.interaction_id, { kind: "approval", baseRevision: 1, decision: "deny" });
    expect(denied.continuation?.text).toContain("Do not do it.");
  });

  it("maps integration failures to allowlisted codes", async () => {
    await grant(WORK);
    for (const [code, expected] of [["denied", "denied"], ["missing", "not_granted"], ["unavailable", "unavailable"], ["ambiguous", "unavailable"]] as const) {
      const { tools } = setup(vi.fn(async () => { throw new BotIntegrationError(code); }));
      await expect(tools.call(binding, read)).rejects.toEqual(new BotBrokerActionError(expected));
    }
    const aborted = new AbortController();
    aborted.abort();
    const { tools } = setup(vi.fn(async () => { throw new BotIntegrationError("unavailable"); }));
    await expect(tools.call(binding, read, aborted.signal)).rejects.toEqual(new BotBrokerActionError("timeout"));
  });
});

describe("final rabbit effect guard on the provider call", () => {
  // The owner's Deny or Pause can be saved after the broker's last check, while the call claims its approval and
  // re-reads its grant. Driven through the real dispatcher, with the real gate reading a rule the test flips.
  it.each([
    ["a send", "deny", "denied"], ["a send", "pause", "not_granted"], ["a read", "pause", "not_granted"],
  ] as const)("never makes %s when the owner's %s lands after the approval claim, before the grant is re-read", async (kind, change, code) => {
    await grant(WORK);
    const args = kind === "a send" ? send : read;
    const state = { rule: "allow" as "allow" | "deny", paused: false };
    const gate = createRabbitActionGate({ decide: async () => ({ rule: state.rule, profiled: true }) },
      { enabled: async () => true, paused: async () => state.paused });
    let entered!: () => void, release!: () => void, holding = false;
    const started = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const provider = vi.fn(async () => ({ data: { id: "m1" } }));
    // The source recheck is the first step after the approval claim, so holding it holds the real call right there.
    const { tools, interactions } = setup(provider, undefined, async () => { if (holding) { holding = false; entered(); await held; } }, undefined, RECIPE,
      (bound, call) => gate.assertEffect(bound, { capability: "integration.call", args: call }));
    const dispatcher = createBotToolDispatcher({ homePath: tmpdir(), integrations: tools });
    const request = (toolCallId: string) => BotToolRequestSchema.parse({ toolCallId, capability: "integration.call", args });
    const signal = new AbortController().signal;
    let approvalId: string | undefined;
    if (kind === "a send") {
      await dispatcher.dispatch(binding, request("call_ask"), signal);
      const [approval] = await pending();
      await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });
      approvalId = approval!.interaction_id;
    }
    holding = true;
    const result = dispatcher.dispatch({ ...binding, runId: "run_mail2" }, request("call_effect"), signal);
    await started;
    try {
      if (approvalId) expect((await createBotApprovalsRepository(db).get({ ownerId: OWNER, approvalId }))?.claimedAt).not.toBeNull();
      if (change === "pause") state.paused = true; else state.rule = "deny";
    } finally { release(); }
    await expect(result).rejects.toEqual(new BotBrokerActionError(code));
    expect(provider).not.toHaveBeenCalled();
  });

  it("never sends an approved calendar invitation after the owner denies external messages (Codex P0)", async () => {
    const CALENDAR: BotIntegrationConnection = { connectionId: "conn_cal", service: "google_calendar", label: "Work" };
    connected = [WORK, CALENDAR];
    await grant(CALENDAR, ["read", "write"]);
    const recipe = { ...RECIPE, integrations: [{ service: "google_calendar", effects: ["read", "write"], required: true }] } as BotRecipe;
    const denied = new Set<string>();
    const gate = createRabbitActionGate({ decide: async ({ action }) => ({ rule: denied.has(action) ? "deny" : "allow", profiled: true }) },
      { enabled: async () => true });
    const provider = vi.fn(async () => ({ data: { id: "event_1" } }));
    const { tools, interactions } = setup(provider, undefined, undefined, undefined, recipe,
      (bound, call) => gate.assertEffect(bound, { capability: "integration.call", args: call }));
    const dispatcher = createBotToolDispatcher({ homePath: tmpdir(), integrations: tools });
    const invite = { service: "google_calendar", action: "create_event_with_attendees", connectionId: CALENDAR.connectionId, params: {
      summary: "Sync", start: "2026-09-29T09:00:00Z", end: "2026-09-29T09:30:00Z", attendees: [{ email: "guest@example.com" }], sendUpdates: "all" } };
    const request = (toolCallId: string) => BotToolRequestSchema.parse({ toolCallId, capability: "integration.call", args: invite });
    const signal = new AbortController().signal;
    await dispatcher.dispatch(binding, request("call_ask"), signal);
    const [approval] = await pending();
    await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });
    // The owner approved this invitation, then set "message people outside" to Deny before the rabbit's next run.
    denied.add("message_external");
    await expect(dispatcher.dispatch({ ...binding, runId: "run_mail2" }, request("call_effect"), signal)).rejects.toEqual(new BotBrokerActionError("denied"));
    expect(provider).not.toHaveBeenCalled();
  });

  it("makes the call when nothing changed, asking the guard after the grant is re-read", async () => {
    await grant(WORK);
    const order: string[] = [];
    const provider = vi.fn(async () => { order.push("provider"); return { data: { threads: [] } }; });
    const { tools } = setup(provider, undefined, async () => { order.push("source"); }, undefined, RECIPE, async (_bound, call) => { order.push(`guard:${call.action}`); });
    const dispatcher = createBotToolDispatcher({ homePath: tmpdir(), integrations: tools });
    await dispatcher.dispatch(binding, BotToolRequestSchema.parse({ toolCallId: "call_read", capability: "integration.call", args: read }), new AbortController().signal);
    expect(order).toEqual(["source", "source", "guard:list_threads", "provider"]);
  });

  it.each(["deny", "pause"] as const)("refuses an approved send if %s lands while waiting for the platform pacer", async (change) => {
    await grant(WORK);
    const state = { denied: false, paused: false };
    const gate = createRabbitActionGate(
      { decide: async () => ({ rule: state.denied ? "deny" : "allow", profiled: true }) },
      { enabled: async () => true, paused: async () => state.paused },
    );
    const startSend = vi.fn(async () => Response.json({ data: { id: "sent" } }));
    const inventory = [{ id: WORK.connectionId, service: WORK.service, account_label: WORK.label, status: "active" }];
    const transport = createPlatformIntegrationTransport({
      baseUrl: "https://platform.internal/i", machineToken: "test",
      fetchImpl: async (url) => String(url).endsWith("/call") ? startSend() : Response.json(inventory),
    });
    const queued = Promise.withResolvers<void>();
    const pacedClient = createBotIntegrationClient((owner, request) => {
      if (request.path === "/call") queued.resolve();
      return transport(owner, request);
    });
    const { tools, interactions } = setup(vi.fn(pacedClient.call), undefined, undefined, undefined, RECIPE,
      (bound, args) => gate.assertEffect(bound, { capability: "integration.call", args }));
    const dispatcher = createBotToolDispatcher({ homePath: tmpdir(), integrations: tools });
    const request = (toolCallId: string) => BotToolRequestSchema.parse({ toolCallId, capability: "integration.call", args: send });
    const signal = new AbortController().signal;
    await dispatcher.dispatch(binding, request("call_ask"), signal);
    const [approval] = await pending();
    await interactions.resolve(OWNER, CHAT, approval!.interaction_id, { kind: "approval", baseRevision: 1, decision: "approve" });

    // Freeze the pacer's monotonic clock while a recent start holds the next slot.
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      await pacedClient.inventory(OWNER);
      const effect = dispatcher.dispatch({ ...binding, runId: "run_mail2" }, request("call_effect"), signal);
      const check = expect(effect).rejects.toEqual(new BotBrokerActionError(change === "deny" ? "denied" : "not_granted"));
      await queued.promise;
      expect(startSend).not.toHaveBeenCalled();
      state.denied = change === "deny";
      state.paused = change === "pause";
      clock.mockReturnValue(1_000);
      await check;
      expect(startSend).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });
});


describe("group integration isolation", () => {
  const group = { scopeId: "scope-company", actorId: "user_member", authEpoch: 4, authorityGeneration: 1, authorityRuntimeId: "owner-runtime" };
  it("refuses private workflow access prompts before reading the owner's connections", async () => {
    await grant(WORK);
    const { tools, client } = setup();
    await expect(tools.ensureAccess({ ...binding, group }, "gmail", ["read"]))
      .rejects.toMatchObject({ code: "denied" });
    expect(client.inventory).not.toHaveBeenCalled();
    await expect(pending()).resolves.toEqual([]);
  });
  it("does not use direct grants, expose private account labels, or request private access", async () => {
    await grant(WORK);
    const { tools, call } = setup();
    const shared = { ...binding, group };
    for (const args of [{}, { service: "gmail" }]) {
      const inventory = await tools.inventory(shared, args);
      expect(JSON.stringify(inventory)).not.toContain('conn_work');
      expect(JSON.stringify(inventory)).not.toContain('Work');
    }
    await expect(tools.call(shared, read)).rejects.toMatchObject({ code: "not_granted" });
    expect(call).not.toHaveBeenCalled();
    await expect(pending()).resolves.toEqual([]);
  });
  it("reads only from a grant explicitly scoped to this group chat", async () => {
    await createBotGrantsRepository(db).grant({ ownerId: OWNER, botId: BOT, service: WORK.service,
      connectionId: WORK.connectionId, accountLabel: WORK.label, effects: ["read"],
      audience: `group:${CHAT}`, grantedByActorId: OWNER, now: AT });
    const { tools, call } = setup();
    await expect(tools.call({ ...binding, group }, read)).resolves.toMatchObject({ ok: true });
    expect(call).toHaveBeenCalledTimes(1);
    await expect(tools.call({ ...binding, chatId: "chat_othergroup", group }, read)).rejects.toMatchObject({ code: "not_granted" });
  });
});
