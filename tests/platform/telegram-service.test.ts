/**
 * Spec 2795 C2 (R-T1-R-T3, Figma 41.4) on a real platform database. Outcomes: only Telegram's signed
 * webhook is accepted; a Start press never links without the owner's confirm; a replayed update is a
 * no-op; one sender's messages run in order; linked text runs on the owner's canonical Chat and the
 * answer comes back; STOP unlinks; the kill switch stops everything; account deletion erases it all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { createCanonicalPlatformTestDb } from "./canonical-phase-postgres.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { readTelegramConfig } from "../../packages/platform/src/telegram/config.js";
import { TelegramSendError } from "../../packages/platform/src/telegram/bot-api.js";
import { createTelegramRepository, TELEGRAM_PER_MINUTE } from "../../packages/platform/src/telegram/repository.js";
import { createTelegramService, TELEGRAM_TEXT } from "../../packages/platform/src/telegram/service.js";
import { createTelegramLinkRoutes } from "../../packages/platform/src/messaging-rabbit/telegram-link-routes.js";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import { eraseMessagingV2Owner } from "../../packages/platform/src/messaging-rabbit/account-deletion.js";
import { messagingPayloadKeyId, resolveMessagingPayloadKeys } from "../../packages/platform/src/messaging-rabbit/payload-keys.js";
import { encryptWhatsAppPayload } from "../../packages/platform/src/whatsapp/crypto.js";
import { WhatsAppAgentClientError } from "../../packages/platform/src/whatsapp/agent-client.js";

const owner = "user_owner";
const secret = "s".repeat(40);
const path = "p".repeat(40);
const config = readTelegramConfig({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_BOT_USERNAME: "matrix_os_bot",
  TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_WEBHOOK_PATH_SECRET: path })!;
let db: PlatformDB;
let closeDb: (() => Promise<void>) | undefined;
let now: number;
let on: boolean;
const api = { sendMessage: vi.fn() };
const agent = { start: vi.fn(), poll: vi.fn() };

beforeEach(async () => {
  vi.resetAllMocks();
  now = Date.UTC(2026, 11, 8, 3); on = true;
  ({ db, close: closeDb } = await createCanonicalPlatformTestDb());
  api.sendMessage.mockResolvedValue(undefined);
  agent.start.mockResolvedValue({ machineId: "machine_1", chatId: "chat_1", runId: "run_1" });
  agent.poll.mockResolvedValue({ state: "complete", text: "Booked for 7pm." });
});
afterEach(async () => { await closeDb?.(); closeDb = undefined; });

function runtime(approvalLink?: Parameters<typeof createTelegramService>[0]["approvalLink"]) {
  const repository = createTelegramRepository(db, Buffer.alloc(32, 9), () => now);
  const service = createTelegramService({ config, repository, agent: agent as never, api, enabled: async () => on,
    publicUrl: "https://app.matrix-os.com", now: () => now, logError: () => undefined, approvalLink });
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

async function link(repository: ReturnType<typeof runtime>["repository"]) {
  const started = await repository.startLink(owner);
  await repository.bindStart(started.code, "42", "hamed");
  return repository.confirm(owner, started.linkId);
}

describe("Telegram review fixes", () => {
  it("keeps a replacement link when another Settings tab submits an old unlink", async () => {
    const { routes, repository } = runtime();
    const previous = await link(repository);
    await repository.disconnect({ owner });
    const replacement = await link(repository);
    expect(replacement.id).not.toBe(previous.id);
    const response = await write(routes, `/api/messaging/rabbit/telegram/connection?connectionId=${previous.id}`, "DELETE");
    expect(response.status).toBe(409);
    expect(await repository.getConnection(owner)).toEqual(replacement);
    const removed = await write(routes, `/api/messaging/rabbit/telegram/connection?connectionId=${replacement.id}`, "DELETE");
    expect(removed.status).toBe(204);
    expect(await repository.getConnection(owner)).toBeNull();
  });

  it("only runs Telegram text provably sent after the current owner's link was confirmed", async () => {
    const { routes, service, repository } = runtime();
    const first = await repository.startLink(owner);
    await repository.bindStart(first.code, "42", "hamed");
    await repository.confirm(owner, first.linkId);
    const delayed = update(42, "sent to the previous owner");
    await repository.disconnect({ owner });

    now += 1_400;
    const replacementOwner = "user_replacement";
    const replacement = await repository.startLink(replacementOwner);
    await repository.bindStart(replacement.code, "42", "hamed");
    const ambiguous = update(42, "sent in the confirmation second");
    await repository.confirm(replacementOwner, replacement.linkId);
    expect((await hook(routes, delayed)).status).toBe(200);
    expect((await hook(routes, ambiguous)).status).toBe(200);
    await drain(service);
    expect(agent.start).not.toHaveBeenCalled();
    expect(api.sendMessage.mock.calls).toEqual([["42", TELEGRAM_TEXT.unlinked], ["42", TELEGRAM_TEXT.unlinked]]);

    now += 1_000;
    await hook(routes, update(42, "sent to the current owner"));
    await drain(service);
    expect(agent.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ owner: replacementOwner, text: "sent to the current owner" }),
      expect.any(Function), expect.any(Function),
    );
  });

  it("never runs text sent before linking, revokes in-flight work on STOP, and asks Telegram to retry when full", async () => {
    const { routes, service, repository } = runtime();
    await hook(routes, update(42, "sent before linking"));
    const started = await repository.startLink(owner);
    await repository.bindStart(started.code, "42", "hamed");
    await repository.confirm(owner, (await repository.pending(owner))!.linkId);
    await drain(service);
    expect(agent.start).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", TELEGRAM_TEXT.unlinked);
    now += 1_000;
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

describe("Telegram payload key rotation", () => {
  const previous = Buffer.alloc(32, 9);
  const current = Buffer.alloc(32, 10);
  const payload = { kind: "reply", text: "queued before rotation" };

  it("leases Telegram jobs sealed with the previous key and reseals checkpoints with the current key", async () => {
    const writer = createTelegramRepository(db, previous, () => now);
    const expiresAt = now + 60_000;
    await writer.enqueue({ id: "tg:rotated", sender: "42", payload, expiresAt });
    await sql`INSERT INTO telegram_jobs (id, sender, payload, state, available_at, expires_at, created_at)
      VALUES ('tg:legacy', '77', ${encryptWhatsAppPayload(payload, previous)}, 'ready', ${now}, ${expiresAt}, ${now})`.execute(db.kysely);

    const keys = resolveMessagingPayloadKeys({
      MESSAGING_PAYLOAD_KEY: current.toString("base64"),
      MESSAGING_PAYLOAD_KEY_PREVIOUS: previous.toString("base64"),
    }, "s".repeat(32), "matrix-telegram-payload-v1")!;
    const reader = createTelegramRepository(db, keys, () => now);
    const rotated = await reader.lease();
    expect(rotated).toMatchObject({ id: "tg:rotated", payload });
    const legacy = await reader.lease();
    expect(legacy).toMatchObject({ id: "tg:legacy", payload });
    const storedKey = async (id: string) => (await sql<{ key_id: string | null }>`
      SELECT key_id FROM telegram_jobs WHERE id = ${id}`.execute(db.kysely)).rows[0]?.key_id;
    expect(await storedKey("tg:rotated")).toBe(messagingPayloadKeyId(previous));
    expect(await storedKey("tg:legacy")).toBeNull();
    expect(await reader.checkpoint(rotated!.id, rotated!.fence, { ...payload, text: "updated after rotation" })).toBe(true);
    expect(await storedKey("tg:rotated")).toBe(messagingPayloadKeyId(current));
    await reader.retry(rotated!.id, rotated!.fence, 0);
    const currentOnly = createTelegramRepository(db, current, () => now);
    expect(await currentOnly.lease()).toMatchObject({ id: "tg:rotated", payload: { text: "updated after rotation" } });
  });

  it("quarantines unreadable Telegram jobs durably and continues leasing", async () => {
    const { repository } = runtime();
    const expiresAt = now + 60_000;
    await repository.enqueue({ id: "tg:damaged", sender: "42", payload, expiresAt });
    await sql`UPDATE telegram_jobs SET payload = 'bad ciphertext' WHERE id = 'tg:damaged'`.execute(db.kysely);
    await createTelegramRepository(db, current, () => now).enqueue({ id: "tg:no-key", sender: "77", payload, expiresAt });
    await repository.enqueue({ id: "tg:healthy", sender: "42", payload, expiresAt });

    expect(await repository.lease()).toMatchObject({ id: "tg:healthy", payload });
    const rows = await sql`SELECT id, state, payload, fence FROM telegram_jobs WHERE id IN ('tg:damaged', 'tg:no-key') ORDER BY id`.execute(db.kysely);
    expect(rows.rows).toEqual([
      { id: "tg:damaged", state: "failed", payload: null, fence: null },
      { id: "tg:no-key", state: "failed", payload: null, fence: null },
    ]);
  });
});

describe("Telegram STOP and checkpoints (codex P1-8, P1-9)", () => {
  it("honours STOP while the kill switch is off: unlinks, revokes queued work, runs and sends nothing", async () => {
    const { routes, service, repository } = runtime();
    await link(repository);
    now += 1_000;
    await hook(routes, update(42, "queued before the pause"));
    on = false;
    expect((await hook(routes, update(42, "STOP"))).status).toBe(200);
    expect(await repository.getConnection(owner)).toBeNull();
    const live = await sql<{ count: string }>`SELECT count(*)::text AS count FROM telegram_jobs WHERE state IN ('ready','leased','sending')`.execute(db.kysely);
    expect(live.rows[0]?.count).toBe("0");
    on = true;
    await drain(service);
    expect(agent.start).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("unlinks on a STOP sent in the same second as the link (Telegram dates have second precision)", async () => {
    const { routes, service, repository } = runtime();
    now += 400;
    await link(repository);
    now += 300;
    // The message date floors to the start of the second, which is before the link's millisecond time.
    await hook(routes, update(42, "STOP"));
    expect(await repository.getConnection(owner)).toBeNull();
    await drain(service);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", TELEGRAM_TEXT.stopped);
  });

  it("commits the unlink, the STOP receipt and its confirmation together, so a retry reports the unlink", async () => {
    const { routes, service, repository } = runtime();
    await link(repository);
    await sql`CREATE FUNCTION telegram_jobs_fault() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected'; END $$ LANGUAGE plpgsql`.execute(db.kysely);
    await sql`CREATE TRIGGER telegram_jobs_fault BEFORE INSERT ON telegram_jobs FOR EACH ROW EXECUTE FUNCTION telegram_jobs_fault()`.execute(db.kysely);
    const stop = update(42, "STOP");
    expect((await hook(routes, stop)).status).toBe(503);
    // Nothing was half-done: the link is still there for the retry to remove.
    expect(await repository.getConnection(owner)).not.toBeNull();
    await sql`DROP TRIGGER telegram_jobs_fault ON telegram_jobs`.execute(db.kysely);
    expect((await hook(routes, stop)).status).toBe(200);
    expect(await repository.getConnection(owner)).toBeNull();
    // A second redelivery changes nothing and confirms nothing more.
    expect((await hook(routes, stop)).status).toBe(200);
    await drain(service);
    expect(api.sendMessage.mock.calls).toEqual([["42", TELEGRAM_TEXT.stopped]]);
  });

  it("keeps the saved admission when the owner computer fails after it was persisted, and retries with it", async () => {
    const { routes, service, repository } = runtime();
    await link(repository);
    now += 1_000;
    const prepared = { machineId: "machine_1", chatId: "chat_0123456789abcdef", request: { clientRequestId: `req_${"a".repeat(64)}`, baseRevision: 3,
      parts: [{ type: "text", text: "Book dinner" }], selection: { instanceId: "matrix_pi", model: "model_1" }, permissionMode: "supervised", interactionMode: "default" } };
    agent.start.mockImplementationOnce(async (_input: unknown, _authorize: unknown, persist: (value: unknown) => Promise<boolean>) => {
      expect(await persist(prepared)).toBe(true);
      throw new Error("owner computer unavailable");
    });
    await hook(routes, update(42, "Book dinner"));
    await service.tick();
    expect(agent.start).toHaveBeenCalledTimes(1);
    now += 5_000;
    await drain(service);
    expect(agent.start).toHaveBeenCalledTimes(2);
    expect(agent.start.mock.calls[1]![0]).toMatchObject({ text: "Book dinner", preparedAdmission: prepared });
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", "Booked for 7pm.");
  });
});

describe("Telegram queue recovery", () => {
  it("keeps the first inbound turn queued while its Chat is busy", async () => {
    const { routes, service, repository } = runtime();
    await link(repository);
    now += 1_000;
    agent.start.mockRejectedValue(new WhatsAppAgentClientError("chat_busy"));

    expect((await hook(routes, update(42, "First follow-up"))).status).toBe(200);
    expect((await hook(routes, update(42, "Second follow-up"))).status).toBe(200);
    for (let attempt = 0; attempt < 6; attempt++) {
      await service.tick();
      now += 30_000;
    }
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(agent.start.mock.calls.map(([input]) => input.text)).toEqual(Array(6).fill("First follow-up"));

    agent.start.mockResolvedValue({ machineId: "machine_1", chatId: "chat_1", runId: "run_1" });
    await drain(service);
    expect(agent.start.mock.calls.slice(6).map(([input]) => input.text)).toEqual(["First follow-up", "Second follow-up"]);
    expect(api.sendMessage.mock.calls).toEqual([["42", "Booked for 7pm."], ["42", "Booked for 7pm."]]);
  });

  it("admits later Telegram messages in order while an earlier run awaits approval", async () => {
    const approvalUrl = "https://app.matrix-os.com/approve/test-approval";
    const approval = { state: "approval", approval: { approvalId: "approval_1", title: "Reserve the table", risk: "medium" } };
    const { routes, service, repository } = runtime(async () => approvalUrl);
    await link(repository);
    now += 1_000;
    let approved = false;
    agent.start.mockImplementation(async ({ text }: { text: string }) => ({
      machineId: "machine_1", chatId: "chat_1", runId: text === "Book dinner" ? "run_1" : text === "First follow-up" ? "run_2" : "run_3",
    }));
    agent.poll.mockImplementation(async (_owner: string, checkpoint: { runId: string }) => {
      if (checkpoint.runId === "run_1" && !approved) return approval;
      return { state: "complete", text: checkpoint.runId === "run_1" ? "Booked for 7pm." : checkpoint.runId };
    });

    expect((await hook(routes, update(42, "Book dinner"))).status).toBe(200);
    await drain(service);
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith("42", expect.stringContaining(approvalUrl));
    expect((await hook(routes, update(42, "First follow-up"))).status).toBe(200);
    expect((await hook(routes, update(42, "Second follow-up"))).status).toBe(200);
    await drain(service);
    expect(agent.start.mock.calls.map(([input]) => input.text)).toEqual(["Book dinner", "First follow-up", "Second follow-up"]);
    expect(api.sendMessage.mock.calls.slice(1)).toEqual([["42", "run_2"], ["42", "run_3"]]);

    approved = true;
    now += 5_000;
    await drain(service);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", "Booked for 7pm.");
  });

  it.each([[false, 2], [true, 1]] as const)("retries an approval notice only when Telegram confirms non-delivery (ambiguous=%s)", async (ambiguous, attempts) => {
    const approvalUrl = "https://app.matrix-os.com/approve/test-approval";
    const approval = { state: "approval", approval: { approvalId: "approval_1", title: "Reserve the table", risk: "medium" } };
    const { routes, service, repository } = runtime(async () => approvalUrl);
    await link(repository);
    now += 1_000;
    agent.poll.mockResolvedValue(approval);
    api.sendMessage.mockRejectedValueOnce(new TelegramSendError(ambiguous));

    expect((await hook(routes, update(42, "Book dinner"))).status).toBe(200);
    await drain(service);
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith("42", expect.stringContaining(approvalUrl));
    now += 30_000;
    await drain(service);
    expect(api.sendMessage).toHaveBeenCalledTimes(attempts);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", expect.stringContaining(approvalUrl));

    agent.poll.mockResolvedValue({ state: "complete", text: "Booked for 7pm." });
    now += 5_000;
    await drain(service);
    expect(api.sendMessage).toHaveBeenCalledTimes(attempts + 1);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", "Booked for 7pm.");
  });

  it("does not restore queued content when erasure wins before enqueue", async () => {
    const { routes, repository } = runtime();
    await link(repository);
    now += 1_000;
    const enqueue = repository.enqueue;
    vi.spyOn(repository, "enqueue").mockImplementationOnce(async (input) => {
      await eraseMessagingV2Owner(db, owner);
      return enqueue(input);
    });

    expect((await hook(routes, update(42, "Book dinner"))).status).toBe(200);
    expect(await repository.getConnection(owner)).toBeNull();
    const jobs = await sql`SELECT id FROM telegram_jobs WHERE sender = '42'`.execute(db.kysely);
    expect(jobs.rows).toEqual([]);
  });

  it("retries the saved reply after temporary failures before sending", async () => {
    const { routes, service, repository } = runtime();
    await link(repository);
    now += 1_000;
    vi.spyOn(repository, "markSending")
      .mockRejectedValueOnce(new Error("temporary database failure"))
      .mockRejectedValueOnce(new Error("temporary database failure"));

    expect((await hook(routes, update(42, "Book dinner"))).status).toBe(200);
    await drain(service);
    expect(api.sendMessage).not.toHaveBeenCalled();
    now += 2_000;
    await service.tick();
    expect(api.sendMessage).not.toHaveBeenCalled();
    now += 4_000;
    await drain(service);

    expect(agent.start).toHaveBeenCalledTimes(1);
    expect(agent.poll).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls).toEqual([["42", "Booked for 7pm."]]);
  });

  it.each(["medium", "high"])("keeps polling for the final reply after a %s risk approval notice at the queue cap", async (risk) => {
    const approvalUrl = "https://app.matrix-os.com/approve/test-approval";
    const { routes, service, repository } = runtime(async () => approvalUrl);
    await link(repository);
    now += 1_000;
    agent.poll.mockResolvedValueOnce({ state: "approval", approval: { approvalId: "approval_1", title: "Reserve the table", risk } });
    expect((await hook(routes, update(42, "Book dinner"))).status).toBe(200);
    await service.tick(); // Admit the request before filling the queue behind it.
    await sql`INSERT INTO telegram_jobs (id, sender, state, available_at, expires_at, created_at)
      SELECT 'tg:backlog:' || n, '42', 'ready', ${now + 90_000}, ${now + 120_000}, ${now}
      FROM generate_series(1, 99) AS n`.execute(db.kysely);
    await service.tick();
    const noticeUrl = risk === "high" ? "/open?chat=chat_1" : approvalUrl;
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith("42", expect.stringContaining(noticeUrl));

    now += 5_000;
    await service.tick();
    expect(api.sendMessage.mock.calls).toEqual([
      ["42", expect.stringContaining(noticeUrl)],
      ["42", "Booked for 7pm."],
    ]);
  });

  it.each([false, true])("sends one Matrix handoff after five confirmed approval notice rejections (handoff rejected=%s)", async (rejected) => {
    const url = "https://app.matrix-os.com/approve/test-approval";
    const { routes, service, repository } = runtime(async () => url);
    await link(repository);
    now += 1_000;
    agent.poll.mockResolvedValue({ state: "approval", approval: { approvalId: "approval_1", title: "Review", risk: "medium" } });
    for (let attempt = 0; attempt < (rejected ? 6 : 5); attempt++) api.sendMessage.mockRejectedValueOnce(new TelegramSendError(false));
    expect((await hook(routes, update(42, "Book dinner"))).status).toBe(200);
    await service.tick();
    for (let tick = 0; tick < 7; tick++) { await service.tick(); now += 30_001; }
    expect(api.sendMessage).toHaveBeenCalledTimes(6);
    const statusPath = "/api/messaging/rabbit/telegram?include=approval-delivery";
    expect((await (await routes.request(statusPath)).json()).approvalNoticeUndelivered).toBe(rejected);
    expect((await (await routes.request("/api/messaging/rabbit/telegram")).json()).approvalNoticeUndelivered).toBeUndefined();
    expect(api.sendMessage.mock.calls.slice(0, 5).every(([, text]) => text.includes(url))).toBe(true);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", expect.stringContaining("/open?chat=chat_1"));
    agent.poll.mockResolvedValue({ state: "complete", text: "Final answer" });
    await service.tick();
    expect(api.sendMessage).toHaveBeenCalledTimes(7);
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", "Final answer");
    expect((await (await routes.request(statusPath)).json()).approvalNoticeUndelivered).toBe(false);
  });

  it("resumes polling after an approval notice was sent but its queue update failed", async () => {
    const approvalUrl = "https://app.matrix-os.com/approve/test-approval";
    const approval = { state: "approval", approval: { approvalId: "approval_1", title: "Reserve the table", risk: "medium" } };
    const { routes, service, repository } = runtime(async () => approvalUrl);
    await link(repository);
    now += 1_000;
    agent.poll.mockResolvedValueOnce(approval).mockResolvedValueOnce(approval);
    const updateBody = update(42, "Book dinner");
    expect((await hook(routes, updateBody)).status).toBe(200);
    await service.tick();
    await sql`CREATE FUNCTION fail_telegram_send_settlement() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'injected'; END $$ LANGUAGE plpgsql`.execute(db.kysely);
    await sql`CREATE TRIGGER fail_telegram_send_settlement BEFORE UPDATE ON telegram_jobs FOR EACH ROW
      WHEN (OLD.state = 'sending' AND NEW.state = 'ready') EXECUTE FUNCTION fail_telegram_send_settlement()`.execute(db.kysely);
    await service.tick();
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith("42", expect.stringContaining(approvalUrl));
    const row = await sql`SELECT state FROM telegram_jobs WHERE id = ${`tg:${updateBody.update_id}`}`.execute(db.kysely);
    expect(row.rows).toEqual([{ state: "sending" }]);
    await sql`DROP TRIGGER fail_telegram_send_settlement ON telegram_jobs`.execute(db.kysely);
    await service.shutdown();

    const restarted = runtime(async () => approvalUrl).service;
    now += 60_001;
    await restarted.tick();
    expect(api.sendMessage).toHaveBeenCalledTimes(1); // The approval is still pending; the notice should not be sent again.
    now += 5_000;
    await restarted.tick();
    expect(api.sendMessage.mock.calls).toEqual([
      ["42", expect.stringContaining(approvalUrl)],
      ["42", "Booked for 7pm."],
    ]);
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
    now += 1_000;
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
    expect(await repository.retry(first!.id, first!.fence, 2_000)).toBe(true);
    expect(await repository.lease()).toBeNull();
    now += 2_000;
    expect((await repository.lease())?.id).toBe("tg:1");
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

  it.each([
    ["ABot", false],
    ["AbBot", true],
    ["A" + "_".repeat(28) + "bOt", true],
    ["A" + "_".repeat(29) + "bOt", false],
  ] as const)("validates the Telegram bot username length with or without @ (%s)", (username, valid) => {
    for (const prefix of ["", "@"]) {
      const read = () => readTelegramConfig({ TELEGRAM_BOT_TOKEN: config.botToken, TELEGRAM_BOT_USERNAME: prefix + username,
        TELEGRAM_WEBHOOK_SECRET: secret, TELEGRAM_WEBHOOK_PATH_SECRET: path });
      if (valid) expect(read()?.botUsername).toBe(username);
      else expect(read).toThrow("Telegram configuration is invalid");
    }
  });
});
