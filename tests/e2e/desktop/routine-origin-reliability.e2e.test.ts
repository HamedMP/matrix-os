import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer, request, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { _electron, type ElectronApplication, type Page } from "playwright";
import {
  BotDirectChatResponseSchema, ChatAgentListResponseSchema,
  CanonicalChatDetailResponseSchema, CanonicalChatListResponseSchema,
  CanonicalChatNavigationResponseSchema, CanonicalChatTransportFrameSchema,
  type CanonicalChatMessage, type CanonicalChatOutboxEventType, type RoutineChatOriginView,
  RoutineChatOriginViewSchema,
} from "@matrix-os/contracts";
import { createCanonicalChatFixture, routineReceiptReadFixture } from "../../contracts/fixtures/canonical-chat";
import { closeElectronApp } from "./fixtures/close-electron";
import { createEvidenceDirectory } from "./fixtures/evidence-directory";
import { dismissGettingStartedOnInteraction } from "./fixtures/getting-started";
import { startStubGateway, type StubGateway } from "./fixtures/stub-gateway";

// This exercises the actual built renderer and HTTP/SSE clients. Gateway and
// provider responses are synthetic; this does not qualify a live provider/VPS.
const root = resolve(import.meta.dirname, "../../..");
const built = existsSync(join(root, "desktop/out/main/index.js"));
if (!built && process.env.MATRIX_DESKTOP_E2E_REQUIRED === "1") throw new Error("Required Desktop build missing");
const suite = built ? describe : describe.skip;
const fixture = createCanonicalChatFixture("completed");
const { snapshot } = fixture;
const { project: _project, providerBinding, ...baseChat } = snapshot.chat;
const chatId = baseChat.id;
const title = "Routine source reliability";
const requestMessage = snapshot.messages.find(message => message.role === "user")!;
const approvalName = "One-time event delivery";
const approval = {
  sourceChatId: chatId, anchorMessageId: requestMessage.id,
  interaction: {
    interactionId: "in_source_events", chatId: "chat_executor", agentId: "bot_0123456789abcdef", taskId: "task_0123456789abcdef",
    kind: "approval", blocking: true, status: "pending", expiresAt: "2099-01-01T00:00:00.000Z", revision: 1,
    payload: { kind: "approval", tool: "routine.activate", audience: "direct", policyRevision: 1, argsDigest: "a".repeat(64),
      preview: JSON.stringify({ proposal: { name: approvalName, prompt: "Reply in the original Chat", schedule: { kind: "once", at: "2099-01-01T00:00:00.000Z" },
        selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-6-luna" }, authorizedEffects: ["read"] },
      source: { accountId: "account_fixture", computerId: "computer_fixture", grantRevision: 1, definitionRevision: 1 } }) },
  },
} as const;
let originView: RoutineChatOriginView = { sourceChatId: chatId, pending: [], deliveries: [], deliveryPending: false, hasMore: false };
let delivered: CanonicalChatMessage | undefined;
let reconnectCursor: string | undefined;
let replayGap = false;
const streams = new Set<ServerResponse>();
let streamConnections = 0;
const reads: { at: number; status: number; timeline: string | null }[] = [];
let cursor = 0;
let detailReads = 0;
let rateLimited = false;
let truncateNextOriginResponse = false;
let truncatedOriginResponses = 0;
let app: ElectronApplication | undefined;
let page: Page | undefined;
let base: StubGateway | undefined;
let profile: string | undefined;
let evidence: ReturnType<typeof createEvidenceDirectory> | undefined;

function record() {
  return { chat: { ...baseChat, title, revision: 1 + cursor, messageCount: baseChat.messageCount + (delivered ? 1 : 0) }, ...(providerBinding ? { providerBinding } : {}) };
}
function detail() {
  return CanonicalChatDetailResponseSchema.parse({ record: record(), turns: snapshot.turns,
    runs: snapshot.runs, messages: delivered ? [...snapshot.messages, delivered] : snapshot.messages, activities: [], queuedTurns: [] });
}
function frame(value: unknown): string {
  return `data: ${JSON.stringify(CanonicalChatTransportFrameSchema.parse(value))}\n\n`;
}
const server = createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  const json = (value: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value));
  };
  if (url.pathname === "/api/chats/events") {
    if (streams.size >= 4) return json({}, 503);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const lastEvent = req.headers["last-event-id"];
    if (typeof lastEvent === "string") reconnectCursor = lastEvent;
    res.write(frame({ type: "chat.stream.attached" })
      + (replayGap && reconnectCursor ? frame({ type: "chat.replay.gap", reason: "cursor_unavailable" }) : "")
      + frame({ type: "chat.replay.end", nextCursor: cursor }));
    streamConnections++;
    streams.add(res);
    const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15_000);
    res.on("close", () => { clearInterval(heartbeat); streams.delete(res); });
    return;
  }
  if (url.pathname === "/api/chat-agents") return json(ChatAgentListResponseSchema.parse({ enabled: true, agents: [] }));
  if (url.pathname === `/api/chats/${chatId}/bot`) return json(BotDirectChatResponseSchema.parse({ agentId: null }));
  if (url.pathname === "/api/chat-providers") return json(fixture.providerCatalog);
  if (url.pathname === "/api/chat-navigation") {
    const { id, title: chatTitle, titleVersion, activityAt, lifecycle, attention, revision, messageCount, userState, createdAt, updatedAt } = record().chat;
    return json(CanonicalChatNavigationResponseSchema.parse({ version: 1, truncated: false, items: [{
      chat: { id, title: chatTitle, titleVersion, activityAt, lifecycle, attention, revision, messageCount, userState, createdAt, updatedAt },
      readState: { version: 0, unread: false, markedUnread: false, latestIncomingSeq: 0, readThroughSeq: 0 },
      classification: { kind: "ordinary" }, persistence: "personal",
    }] }));
  }
  if (url.pathname === "/api/chats") return json(CanonicalChatListResponseSchema.parse({ items: [record()] }));
  if (url.pathname === `/api/chats/${chatId}`) { detailReads++; return json(detail()); }
  if (url.pathname === `/api/chats/${chatId}/read-state`) { req.resume(); return json(record()); }
  if (req.method === "GET" && url.pathname === `/api/chats/${chatId}/routine-origin`) {
    reads.push({ at: Date.now(), status: rateLimited ? 429 : 200, timeline: url.searchParams.get("timeline") });
    if (rateLimited) return json({ code: "unavailable", message: "This task request is unavailable." }, 429);
    if (truncateNextOriginResponse) {
      truncateNextOriginResponse = false;
      const body = JSON.stringify(RoutineChatOriginViewSchema.parse(originView));
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      // Let the client receive the headers and first bytes, then cut the body.
      res.write(body.slice(0, 16));
      setTimeout(() => { truncatedOriginResponses++; res.destroy(); }, 250);
      return;
    }
    return json(RoutineChatOriginViewSchema.parse(originView));
  }
  if (!base) return json({}, 503);
  const upstream = request(new URL(req.url!, base.url), { method: req.method, headers: req.headers, timeout: 10_000 }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy(new Error("Fixture timeout")));
  upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(upstream);
});

function publish(eventType: CanonicalChatOutboxEventType, message?: CanonicalChatMessage) {
  const event = { cursor: ++cursor, revision: 1 + cursor, chatId, eventType, createdAt: new Date().toISOString() };
  const update = message
    ? frame({ type: "chat.content", event, content: { record: record(), messages: [message] } })
    : frame({ type: "chat.event", event });
  for (const stream of streams) stream.write(update);
}

suite("routine source reliability in actual Electron Chat", () => {
  beforeAll(async () => {
    evidence = createEvidenceDirectory(process.env.MATRIX_ROUTINE_ORIGIN_EVIDENCE_DIR);
    base = await startStubGateway();
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    profile = await mkdtemp(join(tmpdir(), "matrix-routine-origin-e2e-"));
    const launch = (recordVideo = false) => _electron.launch({
      executablePath: createRequire(join(root, "desktop/package.json"))("electron") as string,
      args: [resolve(import.meta.dirname, "fixtures/canonical-input-electron.mjs")],
      ...(recordVideo ? { recordVideo: { dir: evidence!.path, size: { width: 1280, height: 900 } } } : {}),
      env: { ...process.env, OPERATOR_GATEWAY_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        OPERATOR_USER_DATA_DIR: profile },
    });
    app = await launch();
    const encrypted = await app.evaluate(async ({ app: electronApp, safeStorage }) => {
      await electronApp.whenReady();
      return safeStorage.encryptString(JSON.stringify({ accessToken: "stub-token-1", expiresAt: Date.now() + 3_600_000,
        userId: "user-1", handle: "neo" })).toString("base64");
    });
    await writeFile(join(profile, "credential.bin"), Buffer.from(encrypted, "base64"));
    await closeElectronApp(app);
    app = await launch(Boolean(process.env.MATRIX_ROUTINE_ORIGIN_EVIDENCE_DIR));
    page = await app.firstWindow(); page.setDefaultTimeout(20_000);
    await dismissGettingStartedOnInteraction(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Chat", exact: true }).first().dblclick();
    await page.getByRole("button", { name: title, exact: true }).click();
    await page.getByText("Build the canonical Chat contract.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Maximize", exact: true }).click();
  }, 60_000);

  afterAll(async () => {
    if (page && !page.isClosed() && evidence) await page.screenshot({ path: join(evidence.path, "electron-last-state.png") });
    if (app) await closeElectronApp(app);
    for (const stream of streams) stream.end(); streams.clear();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await base?.close();
    if (profile) await rm(profile, { recursive: true, force: true });
    evidence?.cleanup();
  });

  it("leaves an idle Chat quiet even as non-schedule Bot events arrive", async () => {
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    await expect.poll(() => streams.size).toBeGreaterThan(0);
    const readCount = reads.length;
    expect(reads.at(-1)?.timeline).toBe("3");
    const detailsBefore = detailReads;
    for (let i = 0; i < 12; i++) { publish("bot.task.updated"); await page!.waitForTimeout(100); }
    // Prove the real SSE consumer handled updates before checking its side effect.
    await expect.poll(() => detailReads).toBeGreaterThan(detailsBefore);
    await page!.waitForTimeout(10_200);
    expect(reads).toHaveLength(readCount);
    await page!.screenshot({ path: join(evidence!.path, "electron-bounded-event-reads.png") });
  });

  it("keeps empty ordinary Chat usable and observes the 429 cooldown", async () => {
    rateLimited = true;
    publish("interaction.requested");
    await expect.poll(() => reads.at(-1)?.status, { timeout: 7_000 }).toBe(429);
    const limitedCount = reads.length;
    const composer = page!.locator('[contenteditable="true"]').first();
    await composer.fill("An ordinary Chat draft stays available.");
    for (let i = 0; i < 12; i++) { publish("interaction.requested"); await page!.waitForTimeout(100); }
    // The active SSE stream must not bypass the read cooldown.
    await page!.waitForTimeout(10_100);
    expect(reads.length).toBe(limitedCount);
    expect(await page!.getByText("Scheduled task status could not be confirmed. Refresh before responding again.", { exact: true }).count()).toBe(0);
    expect(await page!.getByRole("button", { name: "Refresh scheduled tasks", exact: true }).count()).toBe(0);
    expect(await composer.innerText()).toBe("An ordinary Chat draft stays available.");
    await page!.screenshot({ path: join(evidence!.path, "electron-quiet-rate-limit.png") });
    rateLimited = false;
  }, 25_000);

  it("recovers the first approval after a truncated response, then reconciles a reconnect gap and streamed result", async () => {
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    await expect.poll(() => streams.size).toBeGreaterThan(0);
    originView = { ...originView, pending: [approval] };
    const beforeApproval = reads.length;
    const connectionsBefore = streamConnections;
    truncateNextOriginResponse = true;
    publish("interaction.requested");
    await expect.poll(() => truncatedOriginResponses, { timeout: 65_000 }).toBe(1);
    const card = page!.getByRole("region", { name: `Schedule ${approvalName}` });
    await card.waitFor({ timeout: 9_000 });
    expect(reads).toHaveLength(beforeApproval + 2);
    expect(streamConnections).toBe(connectionsBefore);
    await page!.screenshot({ path: join(evidence!.path, "electron-approval-original-turn.png") });

    originView = { ...originView, pending: [], history: [
      { ...approval, decision: "approve", interaction: { ...approval.interaction, status: "resolved", revision: 2 } },
    ] };
    replayGap = true;
    const beforeGap = reads.length;
    for (const stream of [...streams]) stream.end();
    await card.getByText("Approved", { exact: true }).waitFor();
    expect(reconnectCursor).toBeDefined();
    expect(reads).toHaveLength(beforeGap + 1);
    replayGap = false;

    const receipt = routineReceiptReadFixture(chatId).find(message => message.id === "msg_receipt")!;
    delivered = { ...receipt, purpose: "system", createdAt: new Date().toISOString(), seq: (snapshot.messages.at(-1)?.seq ?? 0) + 1 };
    const beforeReceipt = reads.length;
    publish("chat.updated", delivered);
    const result = page!.getByText("The scheduled result", { exact: true });
    await result.waitFor();
    const order = await card.evaluate((element) => {
      const resultElement = document.querySelector("[data-routine-receipt]");
      return Boolean(resultElement && element.compareDocumentPosition(resultElement) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    await expect.poll(() => reads.length, { timeout: 8_000 }).toBe(beforeReceipt + 1);
    await page!.screenshot({ path: join(evidence!.path, "electron-reconnected-approval-and-result.png") });
    await writeFile(join(evidence!.path, "electron-request-summary.json"), JSON.stringify({
      fixture: "Actual Electron renderer with schema-validated synthetic HTTP/SSE Gateway; no provider invocation",
      requests: reads,
      truncatedOriginResponses,
    }, null, 2));
  }, 95_000);
});
