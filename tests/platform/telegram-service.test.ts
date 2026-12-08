/**
 * Spec 2795 C2 (R-T1-R-T3, Figma 41.4) on a real platform database. Outcomes: only Telegram's signed
 * webhook is accepted; a Start press never links without the owner's confirm; a replayed update is a
 * no-op; one sender's messages run in order; linked text runs on the owner's canonical Chat and the
 * answer comes back; STOP unlinks; the kill switch stops everything; account deletion erases it all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { readTelegramConfig } from "../../packages/platform/src/telegram/config.js";
import { createTelegramRepository, TELEGRAM_PER_MINUTE } from "../../packages/platform/src/telegram/repository.js";
import { createTelegramService, TELEGRAM_TEXT } from "../../packages/platform/src/telegram/service.js";
import { createTelegramLinkRoutes } from "../../packages/platform/src/messaging-rabbit/telegram-link-routes.js";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import { eraseMessagingV2Owner } from "../../packages/platform/src/messaging-rabbit/account-deletion.js";

const owner = "user_owner";
const secret = "s".repeat(40);
const path = "p".repeat(40);
const config = readTelegramConfig({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_BOT_USERNAME: "matrix_os_bot",
  TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_WEBHOOK_PATH_SECRET: path })!;
let db: PlatformDB;
let now: number;
let on: boolean;
const api = { sendMessage: vi.fn() };
const agent = { start: vi.fn(), poll: vi.fn() };

beforeEach(async () => {
  vi.resetAllMocks();
  now = Date.UTC(2026, 11, 8, 3); on = true;
  ({ db } = await createTestPlatformDb());
  await migrateMessagingV2(db.kysely as never);
  api.sendMessage.mockResolvedValue(undefined);
  agent.start.mockResolvedValue({ machineId: "machine_1", chatId: "chat_1", runId: "run_1" });
  agent.poll.mockResolvedValue({ state: "complete", text: "Booked for 7pm." });
});
afterEach(async () => { await destroyTestPlatformDb(db); });

function runtime() {
  const repository = createTelegramRepository(db, Buffer.alloc(32, 9), () => now);
  const service = createTelegramService({ config, repository, agent: agent as never, api, enabled: async () => on,
    publicUrl: "https://app.matrix-os.com", now: () => now, logError: () => undefined });
  const routes = new Hono().route("/", service.webhook()).route("/", createTelegramLinkRoutes({ resolveOwner: async () => owner,
    gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } }), publicOrigin: "https://app.matrix-os.com", now: () => new Date(now),
    telegram: { repository, botUsername: config.botUsername } }));
  return { repository, service, routes };
}
let updateId = 1;
const update = (from: number, text: string, username = "hamed") =>
  ({ update_id: updateId++, message: { message_id: 1, date: Math.floor(now / 1000), from: { id: from, is_bot: false, username }, chat: { id: from, type: "private" }, text } });
const hook = (routes: Hono, body: unknown, headers: Record<string, string> = { "x-telegram-bot-api-secret-token": secret }, at = path) =>
  routes.request(`/webhooks/telegram/${at}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
async function drain(service: ReturnType<typeof runtime>["service"]) { for (let i = 0; i < 8; i++) await service.tick(); }
const write = (routes: Hono, route: string, method = "POST") => routes.request(route, { method, headers: { origin: "https://app.matrix-os.com" } });

describe("Telegram review fixes", () => {
  it("never runs text sent before linking, revokes in-flight work on STOP, and asks Telegram to retry when full", async () => {
    const { routes, service, repository } = runtime();
    await hook(routes, update(42, "sent before linking"));
    const started = await repository.startLink(owner);
    await repository.bindStart(started.code, "42", "hamed");
    await repository.confirm(owner, (await repository.pending(owner))!.linkId);
    await drain(service);
    expect(agent.start).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", TELEGRAM_TEXT.unlinked);
    await hook(routes, update(42, "real request"));
    const leased = await repository.lease();
    expect(leased).not.toBeNull();
    await hook(routes, update(42, "STOP"));
    // The leased job's fence no longer matches: it cannot deliver to the unlinked account.
    expect(await repository.finish(leased!.id, leased!.fence, "complete")).toBe(false);
    await drain(service);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", TELEGRAM_TEXT.stopped);
  });

  it("answers a burst with one slow-down notice per minute", async () => {
    const { routes, service } = runtime();
    for (let i = 0; i < 32; i++) await hook(routes, update(77, `m${i}`));
    for (let i = 0; i < 40; i++) await service.tick();
    expect(api.sendMessage.mock.calls.filter((call) => call[1] === TELEGRAM_TEXT.slowDown)).toHaveLength(1);
  });
});

describe("Telegram rabbit (C2)", () => {
  it("rejects a wrong secret token or path secret", async () => {
    const { routes } = runtime();
    expect((await hook(routes, update(42, "hi"), { "x-telegram-bot-api-secret-token": "x".repeat(40) })).status).toBe(401);
    expect((await hook(routes, update(42, "hi"), undefined, "q".repeat(40))).status).toBe(401);
    expect((await hook(routes, update(42, "hi"), {})).status).toBe(401);
  });

  it("links only after the owner confirms the Start press, then runs text on the canonical Chat", async () => {
    const { routes, service, repository } = runtime();
    const started = await (await write(routes, "/api/messaging/rabbit/telegram/link")).json();
    expect(started.deepLink).toBe(`https://t.me/matrix_os_bot?start=${started.code}`);
    expect((await hook(routes, update(42, `/start ${started.code}`))).status).toBe(200);
    await drain(service);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", TELEGRAM_TEXT.bound("@hamed"));
    // Bound is not linked: a leaked code cannot link a stranger by itself.
    expect(await repository.getConnection(owner)).toBeNull();
    const status = await (await routes.request("/api/messaging/rabbit/telegram")).json();
    expect(status).toMatchObject({ state: "confirm", maskedHandle: "@hamed", region: "everywhere" });
    expect((await write(routes, `/api/messaging/rabbit/telegram/link/${status.pendingLinkId}/confirm`)).status).toBe(200);
    expect(await (await routes.request("/api/messaging/rabbit/telegram")).json()).toMatchObject({ state: "linked", maskedHandle: "@hamed" });
    await hook(routes, update(42, "Book dinner for two"));
    await drain(service);
    expect(agent.start).toHaveBeenCalledWith(expect.objectContaining({ owner, sender: "tg:42", text: "Book dinner for two" }), expect.any(Function), expect.any(Function));
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", "Booked for 7pm.");
  });

  it("ignores a retried STOP that was sent before the current link (Greptile #4146)", async () => {
    const { routes, service, repository } = runtime();
    const started = await repository.startLink(owner);
    await repository.bindStart(started.code, "42", "hamed");
    await repository.confirm(owner, (await repository.pending(owner))!.linkId);
    // Telegram retries a STOP whose message date is an hour before this link.
    const stop = update(42, "STOP");
    await hook(routes, { ...stop, message: { ...stop.message, date: Math.floor(now / 1000) - 3600 } });
    await drain(service);
    expect(await repository.getConnectionBySender("42")).not.toBeNull();
  });

  it("treats a replayed update_id as a no-op", async () => {
    const { routes, service } = runtime();
    const body = update(42, "hello");
    await hook(routes, body); await hook(routes, body);
    await drain(service);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("serializes one sender's messages: the second waits while the first is in flight", async () => {
    const { repository } = runtime();
    for (const id of ["tg:1", "tg:2"]) await repository.enqueue({ id, sender: "42", payload: { kind: "incoming", text: "x", username: null }, expiresAt: now + 60_000 });
    await repository.enqueue({ id: "tg:3", sender: "77", payload: { kind: "incoming", text: "y", username: null }, expiresAt: now + 60_000 });
    const first = await repository.lease();
    const second = await repository.lease();
    expect(first?.id).toBe("tg:1");
    expect(second?.id).toBe("tg:3");
    expect(await repository.lease()).toBeNull();
  });

  it("limits one sender to 30 messages a minute", async () => {
    const { repository } = runtime();
    const outcomes = [];
    for (let i = 0; i <= TELEGRAM_PER_MINUTE; i++) outcomes.push(await repository.enqueue({ id: `tg:r${i}`, sender: "42", payload: { kind: "incoming", text: "x", username: null }, expiresAt: now + 60_000 }));
    expect(outcomes.at(-1)).toBe("rate_limited");
  });

  it("STOP unlinks and confirms once; the kill switch stops admission and sending", async () => {
    const { routes, service, repository } = runtime();
    const started = await repository.startLink(owner);
    await repository.bindStart(started.code, "42", "hamed");
    await repository.confirm(owner, (await repository.pending(owner))!.linkId);
    await hook(routes, update(42, "STOP"));
    await drain(service);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", TELEGRAM_TEXT.stopped);
    expect(await repository.getConnection(owner)).toBeNull();
    api.sendMessage.mockClear();
    on = false;
    await hook(routes, update(42, "hello"));
    await drain(service);
    expect(api.sendMessage).not.toHaveBeenCalled();
    const jobs = await sql<{ count: string }>`SELECT count(*)::text AS count FROM telegram_jobs WHERE state = 'ready'`.execute(db.kysely);
    expect(jobs.rows[0]?.count).toBe("0");
  });

  it("erases every Telegram row on account deletion", async () => {
    const { repository } = runtime();
    const started = await repository.startLink(owner);
    await repository.bindStart(started.code, "42", "hamed");
    await repository.confirm(owner, (await repository.pending(owner))!.linkId);
    await repository.enqueue({ id: "tg:z", sender: "42", payload: { kind: "incoming", text: "x", username: null }, expiresAt: now + 60_000 });
    await eraseMessagingV2Owner(db, owner);
    for (const table of ["telegram_connections", "telegram_link_challenges", "telegram_jobs"]) {
      const rows = await sql<{ count: string }>`SELECT count(*)::text AS count FROM ${sql.table(table)}`.execute(db.kysely);
      expect(rows.rows[0]?.count).toBe("0");
    }
  });

  it("refuses a bot username that does not end in bot", () => {
    expect(() => readTelegramConfig({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_BOT_USERNAME: "matrix_rabbit",
      TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_WEBHOOK_PATH_SECRET: path })).toThrow();
  });
});
