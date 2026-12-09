import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMatrixClient, type ClientTransport } from "@matrix-os/client";
import { APP_OS_OPERATIONS, type AppOsCallName } from "@matrix-os/contracts/app-os";
import { MATRIX_RABBIT_ID, RabbitListResponseSchema } from "@matrix-os/contracts/rabbits";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppOsDispatch } from "../../../packages/gateway/src/app-os/dispatch.js";
import { createAppOsOwnerResolver } from "../../../packages/gateway/src/app-os/owner.js";
import { createBotStateTransactions } from "../../../packages/gateway/src/bots/events.js";
import { githubApprovalPreview } from "../../../packages/gateway/src/bots/github-developer-tools.js";
import { createBotInteractionService } from "../../../packages/gateway/src/bots/interactions.js";
import { createBotInteractionsRepository } from "../../../packages/gateway/src/bots/repositories/interactions.js";
import { createBotTasksRepository } from "../../../packages/gateway/src/bots/repositories/tasks.js";
import { ChatAgentStore } from "../../../packages/gateway/src/chat/agent-store.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { ExternalActionLog } from "../../../packages/gateway/src/public-api/external-action-log.js";
import { createGatewayHostFeatureGate } from "../../../packages/gateway/src/public-api/feature-gate.js";
import { createOperationHandlerLookup } from "../../../packages/gateway/src/public-api/operation-handlers.js";
import { createPublicApiRoutes } from "../../../packages/gateway/src/public-api/routes.js";
import { API_TOKEN_CLAIMS_CONTEXT_KEY } from "../../../packages/gateway/src/public-api/token-auth.js";
import { markAuthContextReady, markDelegatedRunPrincipal, requireRequestPrincipal, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { createBotStateDatabase, insertChat } from "../bots/bot-state-support.js";
import { OTHER, OWNER } from "./support.js";

const app = new Hono();
const close: Array<() => Promise<void>> = [];
const seen: string[] = [];
let rabbitsEnabled = true;
let ownRabbitId: string;
let otherRabbitId: string;
let approvalToReview: { chatId: string; interactionId: string; baseRevision: number };
let routineApproval: typeof approvalToReview;
let pushApproval: typeof approvalToReview;
const continued: Array<{ userId: string; chatId: string }> = [];
let selected: ReturnType<ReturnType<typeof createMatrixClient>["computer"]>;

const env = { NODE_ENV: "test", MATRIX_FLAGS: "studio_v2,studio_v2_api,studio_v2_rabbits", MATRIX_USER_ID: OWNER, MATRIX_CLERK_USER_ID: OTHER };
const gate = createGatewayHostFeatureGate(env);
const lookup = createOperationHandlerLookup({ isEnabled: async (flag) =>
  (flag !== "studio_v2_rabbits" || rabbitsEnabled) && await gate.isEnabled(flag) });

beforeAll(async () => {
  const database = await createBotStateDatabase();
  close.unshift(database.destroy);
  const home = await mkdtemp(join(tmpdir(), "rabbit-operations-"));
  close.unshift(() => rm(home, { recursive: true, force: true }));
  const agents = new ChatAgentStore({ homePath: home, db: database.db as never });
  close.unshift(() => agents.close());
  await agents.bootstrap();
  const create = (ownerId: string, name: string) => agents.create({ type: "personal", ownerId }, {
    name, description: "", instructions: "Help with the inbox.", clientRequestId: `req_${name}_seed`,
    selection: { instanceId: "hermes_default", model: "openai:gpt-5.6-sol" },
  });
  ownRabbitId = (await create(OWNER, "Pixel")).id;
  otherRabbitId = (await create(OTHER, "Scout")).id;
  const seedApproval = async (chatId: string, tool: string, preview = "Write a fixture") => {
    await insertChat(database.db, chatId);
    const now = new Date();
    const task = await createBotTasksRepository(database.db).create({ ownerId: OWNER, botId: ownRabbitId, chatId, now: now.toISOString() });
    const { interaction } = await createBotInteractionsRepository(database.db).create({
      ownerId: OWNER, botId: ownRabbitId, chatId, taskId: task.taskId, kind: "approval",
      payload: { kind: "approval", tool, argsDigest: "a".repeat(64), audience: "direct", preview, policyRevision: 1 },
      responderActorId: OWNER, blocking: true, expiresAt: new Date(now.getTime() + 60_000).toISOString(), now: now.toISOString(),
    });
    return { chatId, interactionId: interaction.interactionId, baseRevision: interaction.revision };
  };
  approvalToReview = await seedApproval("chat_rabbitsapproval", "artifact.write");
  routineApproval = await seedApproval("chat_rabbitsroutine", "routine.activate");
  // R.10: a push the owner can allow from now on (the github.developer tool's own preview of the exact call).
  pushApproval = await seedApproval("chat_rabbitspush", "github.developer", githubApprovalPreview(
    { account: "octo-owner", repository: "acme/matrix-os", branch: "matrix/fix-ci" }, { action: "push", path: "matrix-os", expectedHead: "a".repeat(40) }));
  const interactions = createBotInteractionService({
    transact: createBotStateTransactions(new ChatRepository(database.db)),
    handlers: {
      chooseAccount: async () => { throw new Error("This fixture only resolves approvals"); },
      decideApproval: async () => "The owner approved the fixture.",
    },
  });
  const audit = new ExternalActionLog(database.db);
  await audit.bootstrap();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, c.req.header("x-fixture-user") ?? OWNER);
    if (c.req.header("x-fixture-delegated")) markDelegatedRunPrincipal(c);
    const scopes = c.req.header("x-fixture-scopes");
    if (scopes) c.set(API_TOKEN_CLAIMS_CONTEXT_KEY as never, {
      sub: OWNER, tid: "tok_aaaaaaaaaaaaaaaaaaaa", tname: "fixture", scp: scopes.split(","), cmp: ["build"],
    } as never);
    await next();
  });
  const dispatch = createAppOsDispatch({ terminal: null, terminalOwnerIds: [], operationHandler: lookup });
  const api = createPublicApiRoutes({
    dispatch, resolveOwner: createAppOsOwnerResolver(env), gate, ownerIds: [OWNER, OTHER], runtimeSlot: "build", auditLog: async () => audit,
  });
  app.route("/api/v1", api.routes);
  close.unshift(() => api.closeStreams());
  const modules = STUDIO_V2_MODULES.filter(({ id }) => id === "ws6-rabbits");
  const ctx = {
    app, env, homePath: home, chatKysely: database.db, ownerIds: [OWNER, OTHER], requirePrincipal: requireRequestPrincipal,
    botServices: { interactions },
    admitBotContinuation: async (principal, continuation) => {
      continued.push({ userId: principal.userId, chatId: continuation.chatId });
    },
  } as Partial<StudioV2StartupContext> as StudioV2StartupContext;
  const startup = await runStudioV2Modules(ctx, modules, { log: () => undefined });
  close.unshift(() => startup.close());
  expect(startup.started).toEqual(["ws6-rabbits"]);

  const platformTransport: ClientTransport = { async call(_operation, input) {
    expect(input).toEqual({ computer: "build" });
    return {
      handle: "alice", runtimeSlot: "build", label: "Additional Computer", availability: "available", kind: "customer",
      gatewayPath: "/vm/alice?runtime=build", capabilities: ["matrixComputerInventoryV1"],
    };
  } };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    seen.push(`${url.pathname}${url.search}`);
    expect(url.searchParams.get("runtime")).toBe("build");
    return app.request(url.pathname.replace(/^\/vm\/alice/, ""), init);
  };
  selected = createMatrixClient({ platformUrl: "https://app.example", auth: { kind: "session" }, fetch: fetcher, platformTransport }).computer("build");
});

afterAll(async () => { for (const stop of close) await stop(); });

const post = (operation: string, input: unknown, headers: Record<string, string> = {}) => app.request(`/api/v1/${operation}`, {
  method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(input),
});

describe("registered Rabbits operations", () => {
  it("uses generated list and get on the selected computer and isolates the caller's rabbits", async () => {
    const page = await selected.rabbits.list({ limit: 3 });
    expect(page.rabbits.map(({ name }) => name)).toEqual(["The rabbit", "Pixel"]);
    const native = RabbitListResponseSchema.parse(await (await app.request("/api/rabbits?limit=3")).json());
    const withoutClock = (rabbits: typeof page.rabbits) => rabbits.map(({ status: { asOf: _asOf, ...status }, needs, ...rabbit }) => ({
      ...rabbit, status, needs: Object.fromEntries(Object.entries(needs ?? {}).map(([kind, { asOf: _at, ...meter }]) => [kind, meter])),
    }));
    expect(withoutClock(page.rabbits)).toEqual(withoutClock(native.rabbits));
    expect((await selected.rabbits.get({ rabbitId: ownRabbitId })).rabbit.name).toBe("Pixel");
    await expect(selected.rabbits.get({ rabbitId: otherRabbitId })).rejects.toMatchObject({ code: "not_found" });
    expect(seen.slice(0, 3)).toEqual([
      "/vm/alice/api/v1/rabbits.list?runtime=build",
      "/vm/alice/api/v1/rabbits.get?runtime=build",
      "/vm/alice/api/v1/rabbits.get?runtime=build",
    ]);
    expect(await (await post("rabbits.list", {}, { "x-fixture-user": OTHER })).json())
      .toMatchObject({ ok: true, result: { rabbits: [{ name: "The rabbit" }, { name: "Scout" }] } });
  });

  it("registers every published operation and runs profile, draft and warren writes through the SDK", async () => {
    const names = Object.keys(APP_OS_OPERATIONS).filter((name) => name.startsWith("rabbits.")) as AppOsCallName[];
    expect(names).toHaveLength(44);
    for (const name of names) expect(lookup(name), name).toBeDefined();
    const { profile } = await selected.rabbits.profile({ rabbitId: ownRabbitId });
    const patch = { baseRevision: profile.revision, role: "Builder", workIdentity: { email: "pixel@example.test" } };
    expect((await selected.rabbits.update({ rabbitId: ownRabbitId, patch })).profile).toMatchObject({ employee: true });
    await expect(selected.rabbits.update({ rabbitId: ownRabbitId, patch })).rejects.toMatchObject({ code: "conflict" });
    expect((await selected.rabbits.list({ employee: true, default: false })).rabbits.map(({ name }) => name)).toEqual(["Pixel"]);
    expect((await selected.rabbits.list({ employee: false })).rabbits.map(({ name }) => name)).toEqual(["The rabbit"]);
    expect((await selected.rabbits.list({ employee: false, default: true })).rabbits.map(({ name }) => name)).toEqual(["The rabbit"]);
    for (const [filters, rabbitId] of [
      [{ employee: true, default: false }, ownRabbitId],
      [{ employee: false, default: true }, MATRIX_RABBIT_ID],
    ] as const) {
      const response = await post("rabbits.list", filters, { "x-fixture-scopes": "rabbits.read" });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, result: { rabbits: [{ rabbitId }] } });
    }
    const { draft } = await selected.rabbits.drafts.create({ clientRequestId: "req_public_draft", payload: { name: "Coco" } });
    expect((await selected.rabbits.drafts.get({ draftId: draft.draftId })).draft.draftId).toBe(draft.draftId);
    const { warren } = await selected.rabbits.warrens.create({ clientRequestId: "req_public_warren", name: "Builders" });
    expect((await selected.rabbits.warrens.get({ warrenId: warren.warrenId })).warren.name).toBe("Builders");
  });

  it("preserves flags, token scopes and the owner-only boundaries", async () => {
    rabbitsEnabled = false;
    try { await expect(selected.rabbits.list()).rejects.toMatchObject({ code: "unavailable" }); }
    finally { rabbitsEnabled = true; }
    expect((await post("rabbits.list", {}, { "x-fixture-scopes": "rabbits.read" })).status).toBe(200);
    expect((await post("rabbits.list", {}, { "x-fixture-scopes": "agents.read" })).status).toBe(403);
    const { profile } = await selected.rabbits.profile({ rabbitId: ownRabbitId });
    const token = { "x-fixture-scopes": "rabbits.write,rabbits.approve" };
    expect((await post("rabbits.update", { rabbitId: ownRabbitId, patch: { baseRevision: profile.revision, workIdentity: null } }, token)).status).toBe(403);
    expect((await post("rabbits.autonomy.set", { rabbitId: ownRabbitId, baseRevision: profile.revision, autonomy: "full" }, token)).status).toBe(403);
    const approve = { chatId: "chat_1234567890abcdef", interactionId: "in_1234567890abcdef", baseRevision: 1 };
    expect((await post("rabbits.needs.approve", approve, token)).status).toBe(403);
    expect((await post("rabbits.needs.approve", approve, { "x-fixture-delegated": "true" })).status).toBe(403);
    // R.10 Grant and continue saves a standing rule: only the interactive owner, never a token or a delegated run.
    const grant = { rabbitId: ownRabbitId, itemId: "in_1234567890abcdef", baseRevision: profile.revision };
    expect((await post("rabbits.needs.grant", grant, token)).status).toBe(403);
    expect((await post("rabbits.needs.grant", grant, { "x-fixture-delegated": "true" })).status).toBe(403);
    expect((await post("rabbits.needs.snooze", { rabbitId: ownRabbitId, itemId: "in_1234567890abcdef" }, { "x-fixture-scopes": "rabbits.read" })).status).toBe(403);
    expect((await post("rabbits.drafts.hatch", {
      draftId: "hdr_1234567890abcdef", baseRevision: 1, clientRequestId: "req_public_hatch", confirmSettings: true,
    }, token)).status).toBe(403);
    expect((await selected.rabbits.autonomy.set({ rabbitId: ownRabbitId, baseRevision: profile.revision, autonomy: "ask_all" })).profile.autonomy)
      .toBe("ask_all");
    expect((await post("rabbits.list", { pad: "x".repeat(70 * 1024) })).status).toBe(413);
    const malformed = await app.request("/api/v1/rabbits.list", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{not json",
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ ok: false, error: { code: "invalid_request", message: expect.any(String) } });
  });

  it("uses the owner-scoped canonical approval and leaves chat-only decisions pending", async () => {
    const { items } = await selected.rabbits.needs.items({ rabbitId: ownRabbitId });
    expect(items).toContainEqual(expect.objectContaining({
      itemId: approvalToReview.interactionId, fix: expect.objectContaining({ review: expect.anything() }),
    }));
    expect((await post("rabbits.needs.approve", approvalToReview, { "x-fixture-user": OTHER })).status).toBe(404);
    await expect(selected.rabbits.needs.approve(routineApproval)).rejects.toMatchObject({ code: "denied" });
    await expect(selected.rabbits.needs.approve({ ...approvalToReview, baseRevision: approvalToReview.baseRevision + 1 }))
      .rejects.toMatchObject({ code: "conflict" });
    expect(await selected.rabbits.needs.approve(approvalToReview)).toMatchObject({
      interaction: { interactionId: approvalToReview.interactionId, status: "resolved", revision: approvalToReview.baseRevision + 1 },
    });
    expect(continued).toEqual([{ userId: OWNER, chatId: approvalToReview.chatId }]);
    const pending = await selected.rabbits.needs.items({ rabbitId: ownRabbitId });
    expect(pending.items.map(({ itemId }) => itemId).sort()).toEqual([routineApproval.interactionId, pushApproval.interactionId].sort());
  });

  it("grants and snoozes through the SDK against the mounted R.10 routes, at the profile revision", async () => {
    const listed = (await selected.rabbits.needs.items({ rabbitId: ownRabbitId })).items;
    const push = listed.find(({ itemId }) => itemId === pushApproval.interactionId);
    const routine = listed.find(({ itemId }) => itemId === routineApproval.interactionId);
    expect(push?.fix.grant).toMatchObject({ persistent: true, actionClasses: ["push_code"] });
    expect(routine?.fix.grant ?? { persistent: false }).toMatchObject({ persistent: false });
    const { profile } = await selected.rabbits.profile({ rabbitId: ownRabbitId });
    const grant = { rabbitId: ownRabbitId, itemId: pushApproval.interactionId };
    // A stale profile revision keeps the rule unsaved and answers conflict, for the adapter's refetch.
    await expect(selected.rabbits.needs.grant({ ...grant, baseRevision: profile.revision + 1 })).rejects.toMatchObject({ code: "conflict" });
    expect((await post("rabbits.needs.grant", { ...grant, baseRevision: profile.revision }, { "x-fixture-user": OTHER })).status).toBe(404);
    const saved = await selected.rabbits.needs.grant({ ...grant, baseRevision: profile.revision });
    expect(saved).toMatchObject({ added: ["push_code"], profile: { actionOverrides: { push_code: { rule: "allow" } } } });
    // The grant saves the rule only; the approval itself stays pending until rabbits.needs.approve.
    expect((await selected.rabbits.needs.items({ rabbitId: ownRabbitId })).items.map(({ itemId }) => itemId)).toContain(pushApproval.interactionId);
    // Ask me later hides the item and approves nothing.
    expect(await selected.rabbits.needs.snooze({ rabbitId: ownRabbitId, itemId: pushApproval.interactionId }))
      .toMatchObject({ itemId: pushApproval.interactionId, snoozedUntil: expect.any(String) });
    expect((await selected.rabbits.needs.items({ rabbitId: ownRabbitId })).items.map(({ itemId }) => itemId)).toEqual([routineApproval.interactionId]);
  });
});
