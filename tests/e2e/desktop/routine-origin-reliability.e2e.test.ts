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
  CanonicalChatNavigationResponseSchema, CanonicalChatStreamServerFrameSchema,
  RoutineChatOriginViewSchema,
} from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../../contracts/fixtures/canonical-chat";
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
const streams = new Set<ServerResponse>();
const reads: { at: number; status: number }[] = [];
let cursor = 0;
let detailReads = 0;
let rateLimited = false;
let app: ElectronApplication | undefined;
let page: Page | undefined;
let base: StubGateway | undefined;
let profile: string | undefined;
let evidence: ReturnType<typeof createEvidenceDirectory> | undefined;

function record() {
  return { chat: { ...baseChat, title, revision: 1 + cursor }, ...(providerBinding ? { providerBinding } : {}) };
}
function detail() {
  return CanonicalChatDetailResponseSchema.parse({ record: record(), turns: snapshot.turns,
    runs: snapshot.runs, messages: snapshot.messages, activities: [], queuedTurns: [] });
}
function frame(value: unknown): string {
  return `data: ${JSON.stringify(CanonicalChatStreamServerFrameSchema.parse(value))}\n\n`;
}
const server = createServer((req, res) => {
  const url = new URL(req.url!, "http://localhost");
  const json = (value: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value));
  };
  if (url.pathname === "/api/chats/events") {
    if (streams.size >= 4) return json({}, 503);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(frame({ type: "chat.stream.attached" }) + frame({ type: "chat.replay.end" }));
    streams.add(res); res.on("close", () => streams.delete(res)); return;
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
    reads.push({ at: Date.now(), status: rateLimited ? 429 : 200 });
    if (rateLimited) return json({ code: "unavailable", message: "This task request is unavailable." }, 429);
    return json(RoutineChatOriginViewSchema.parse({ sourceChatId: chatId, pending: [], deliveries: [], deliveryPending: false, hasMore: false }));
  }
  if (!base) return json({}, 503);
  const upstream = request(new URL(req.url!, base.url), { method: req.method, headers: req.headers, timeout: 10_000 }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy(new Error("Fixture timeout")));
  upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(upstream);
});

function publishTaskUpdate() {
  const update = frame({ type: "chat.event", event: { cursor: ++cursor, revision: 1 + cursor,
    chatId, eventType: "bot.task.updated", createdAt: new Date().toISOString() } });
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

  it("coalesces real Bot event bursts rather than reading once per event", async () => {
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    await expect.poll(() => streams.size).toBeGreaterThan(0);
    const readCount = reads.length;
    const detailsBefore = detailReads;
    for (let i = 0; i < 12; i++) { publishTaskUpdate(); await page!.waitForTimeout(100); }
    // Prove the real SSE consumer handled updates before checking its side effect.
    await expect.poll(() => detailReads).toBeGreaterThan(detailsBefore);
    expect(reads.length - readCount).toBeLessThanOrEqual(1);
    await page!.screenshot({ path: join(evidence!.path, "electron-bounded-event-reads.png") });
  });

  it("keeps empty ordinary Chat usable and observes the 429 cooldown", async () => {
    rateLimited = true;
    await expect.poll(() => reads.at(-1)?.status, { timeout: 7_000 }).toBe(429);
    const limitedCount = reads.length;
    const composer = page!.locator('[contenteditable="true"]').first();
    await composer.fill("An ordinary Chat draft stays available.");
    for (let i = 0; i < 12; i++) { publishTaskUpdate(); await page!.waitForTimeout(100); }
    // Wait across two ordinary polling ticks: events and polling must both honor cooldown.
    await page!.waitForTimeout(10_100);
    expect(reads.length).toBe(limitedCount);
    expect(await page!.getByText("Scheduled task status could not be confirmed. Refresh before responding again.", { exact: true }).count()).toBe(0);
    expect(await page!.getByRole("button", { name: "Refresh scheduled tasks", exact: true }).count()).toBe(0);
    expect(await composer.innerText()).toBe("An ordinary Chat draft stays available.");
    await page!.screenshot({ path: join(evidence!.path, "electron-quiet-rate-limit.png") });
    await writeFile(join(evidence!.path, "electron-request-summary.json"), JSON.stringify({
      fixture: "Actual Electron renderer with schema-validated synthetic HTTP/SSE Gateway; no provider invocation",
      requests: reads,
    }, null, 2));
  }, 25_000);
});
