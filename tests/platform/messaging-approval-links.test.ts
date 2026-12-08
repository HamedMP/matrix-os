/**
 * Spec 2795 C5 (R-W7, R-X3, Figma 41.3) on a real platform database. Outcomes: a run waiting on an
 * approval sends a single-use link instead of a bare Chat link; opening the link (or a preview fetch)
 * never decides; only the owner may decide, from the exact origin; the first decision wins and later
 * ones see "already decided"; a relay failure leaves the link usable and a retry applies once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { AccountDeletionRepository } from "../../packages/platform/src/account-deletion/repository.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { createApprovalLinkIssuer, createApprovalLinks, APPROVAL_LINK_TTL_MS, APPROVAL_LINKS_PER_OWNER, hashApprovalToken, type ApprovalLinkDatabase } from "../../packages/platform/src/messaging-rabbit/approval-links.js";
import { createApprovalRoutes } from "../../packages/platform/src/messaging-rabbit/approval-routes.js";
import { createTelegramRepository } from "../../packages/platform/src/telegram/repository.js";
import { createTelegramService } from "../../packages/platform/src/telegram/service.js";
import { readTelegramConfig } from "../../packages/platform/src/telegram/config.js";

const origin = "https://app.matrix-os.com";
let db: PlatformDB;
let clock: Date;
let caller: string | null;
const relay = vi.fn();

beforeEach(async () => {
  vi.resetAllMocks();
  clock = new Date("2026-12-08T03:00:00Z"); caller = "user_owner";
  ({ db } = await createTestPlatformDb());
  await migrateMessagingV2(db.kysely as never);
  relay.mockResolvedValue({ decided: "applied" });
});
afterEach(async () => { await destroyTestPlatformDb(db); });

function setup() {
  const links = createApprovalLinks(db.kysely as unknown as Kysely<ApprovalLinkDatabase>, () => clock);
  const app = new Hono().route("/", createApprovalRoutes({ links, relay, resolveOwner: async () => caller, publicOrigin: origin, publishableKey: "pk_test_x", now: () => clock }));
  return { links, app };
}
const link = (links: ReturnType<typeof setup>["links"]) => links.create({ owner: "user_owner", machineId: "machine_1", chatId: "chat_1",
  runId: "run_1", approvalId: "approval_1", title: "Book a table for two at 7pm", risk: "low", channel: "whatsapp" });
const decide = (app: Hono, token: string, decision = "approve", from = origin) => app.request(`/api/messaging/approvals/${token}/decision`,
  { method: "POST", headers: { "content-type": "application/json", origin: from }, body: JSON.stringify({ decision }) });

describe("Approval links (R-W7)", () => {
  it("never decides on GET: the page and the read are safe for link previews", async () => {
    const { links, app } = setup();
    const { token } = await link(links);
    const page = await app.request(`/approve/${token}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-[a-f0-9]{32}'/);
    for (let i = 0; i < 3; i++) expect(await (await app.request(`/api/messaging/approvals/${token}`)).json()).toMatchObject({ state: "pending", title: "Book a table for two at 7pm", channel: "whatsapp" });
    expect(relay).not.toHaveBeenCalled();
    expect((await decide(app, token)).status).toBe(200);
  });

  it("decides once: the first decision wins and a second sees already decided", async () => {
    const { links, app } = setup();
    const { token } = await link(links);
    expect(await (await decide(app, token)).json()).toEqual({ decided: "applied", decision: "approve" });
    const second = await decide(app, token, "decline");
    expect(second.status).toBe(409);
    expect((await second.json()).view).toMatchObject({ state: "decided", decision: "approve" });
    expect(relay).toHaveBeenCalledTimes(1);
    expect(relay.mock.calls[0]![0]).toMatchObject({ owner: "user_owner", machineId: "machine_1", chatId: "chat_1", runId: "run_1", approvalId: "approval_1", decision: "approve" });
  });

  it("settles with the decision another surface already made, not the visitor's choice (codex P1-5)", async () => {
    // Studio declined first; the link visitor then pressed Approve.
    relay.mockResolvedValueOnce({ decided: "already_decided", decision: "decline" });
    const { links, app } = setup();
    const { token } = await link(links);
    expect(await (await decide(app, token, "approve")).json()).toEqual({ decided: "already_decided", decision: "decline" });
    expect(await (await app.request(`/api/messaging/approvals/${token}`)).json()).toMatchObject({ state: "decided", decision: "decline", decidedSurface: "another surface" });
    // The link is settled: no further retries are offered or relayed.
    expect((await decide(app, token, "approve")).status).toBe(409);
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it.each(["cancelled", "expired"] as const)("returns and persists a canonical %s outcome", async (decision) => {
    relay.mockResolvedValueOnce({ decided: "already_decided", decision });
    const { links, app } = setup();
    const { token } = await link(links);
    expect(await (await decide(app, token)).json()).toEqual({ decided: "already_decided", decision });
    expect(await (await app.request(`/api/messaging/approvals/${token}`)).json())
      .toMatchObject({ state: "decided", decision });
    expect((await decide(app, token)).status).toBe(409);
    expect(relay).toHaveBeenCalledOnce();
  });

  it("refuses high-risk approval links even with a digest and keeps low- and medium-risk links", async () => {
    const { links } = setup();
    const issue = createApprovalLinkIssuer(links, origin, db, {})("whatsapp");
    const base = { owner: "user_owner", connectionId: "link_1", machineId: "machine_1", chatId: "chat_1", runId: "run_1" };
    await sql`INSERT INTO whatsapp_connections (id, owner, sender, consent_version, created_at)
      VALUES ('link_1','user_owner','49123456789','v1',0)`.execute(db.kysely);
    const approval = { approvalId: "approval_pay", title: "Pay $310 for the flight", risk: "high" as const, allowedDecisions: ["approve", "decline"] };
    expect(await issue({ ...base, approval })).toBeNull();
    expect(await issue({ ...base, approval: { ...approval, actionDigest: "d".repeat(64) } })).toBeNull();
    const rows = await (db.kysely as unknown as Kysely<ApprovalLinkDatabase>).selectFrom("messaging_approval_links").select("approval_id").execute();
    expect(rows).toEqual([]);
    for (const risk of ["low", "medium"] as const) {
      expect(await issue({ ...base, approval: { ...approval, approvalId: `approval_${risk}`, risk } })).toMatch(/\/approve\//);
    }
  });

  it("checks the polled connection and account deletion before storing an approval", async () => {
    const { links } = setup();
    const secret = "test-account-deletion-secret-32-bytes";
    const issue = createApprovalLinkIssuer(links, origin, db, { ACCOUNT_DELETION_SECRET: secret })("telegram");
    const request = { owner: "user_owner", connectionId: "original", machineId: "machine_1", chatId: "chat_1", runId: "run_1",
      approval: { approvalId: "approval_1", title: "Check report", risk: "medium" as const } };
    await sql`INSERT INTO telegram_connections (id, owner, telegram_user_id, created_at) VALUES ('replacement','user_owner','42',0)`.execute(db.kysely);
    expect(await issue(request)).toBeNull();
    expect(await issue({ ...request, connectionId: "replacement", approval: { ...request.approval, approvalId: "rcact_" + "a".repeat(32) } })).toBeNull();
    await new AccountDeletionRepository(db.kysely, { secret, now: () => clock }).accept({ clerkUserId: request.owner, appleTokens: [] }, false);
    expect(await issue({ ...request, connectionId: "replacement" })).toBeNull();
    expect((await sql`SELECT approval_id FROM messaging_approval_links`.execute(db.kysely)).rows).toEqual([]);
  });

  it.each([{ risk: "high" as const, approval_id: "approval_1" },
    { risk: "medium" as const, approval_id: "rcact_" + "b".repeat(32) }])("blocks a saved link requiring Matrix approval ($approval_id)", async (approval) => {
    const { links, app } = setup();
    const { token } = await link(links);
    await (db.kysely as unknown as Kysely<ApprovalLinkDatabase>).updateTable("messaging_approval_links")
      .set({ ...approval, action_digest: "d".repeat(64) })
      .where("token_hash", "=", hashApprovalToken(token)).executeTakeFirstOrThrow();
    expect(await (await app.request(`/api/messaging/approvals/${token}`)).json()).toMatchObject({ state: "expired" });
    expect((await decide(app, token)).status).toBe(409);
    expect(relay).not.toHaveBeenCalled();
  });

  it("keeps the link usable after a relay failure, and the retry applies once", async () => {
    relay.mockRejectedValueOnce(new Error("asleep"));
    const { links, app } = setup();
    const { token } = await link(links);
    expect((await decide(app, token)).status).toBe(503);
    expect(await (await app.request(`/api/messaging/approvals/${token}`)).json()).toMatchObject({ state: "pending" });
    expect((await decide(app, token)).status).toBe(200);
    expect(relay).toHaveBeenCalledTimes(2);
    expect(relay.mock.calls[0]![0].clientRequestId).toBe(relay.mock.calls[1]![0].clientRequestId);
  });

  it("a slower, expired claim cannot settle a newer one, and a crashed claim is usable again after its lease", async () => {
    const { links } = setup();
    const { token } = await link(links);
    const first = (await links.claim(token, "user_owner", "approve"))!;
    clock = new Date(clock.getTime() + 10 * 60_000);
    const second = (await links.claim(token, "user_owner", "decline"))!;
    expect(second.revision).toBeGreaterThan(first.revision);
    // The first relay finally answers: its settle must not touch the second claim.
    await links.settle(first.token_hash, first.revision, "retry", "");
    expect((await links.view(token, "user_owner"))).toMatchObject({ state: "submitting", decision: "decline" });
    // The second claim crashes before settling: the sweep returns the link to pending once its lease is over.
    clock = new Date(clock.getTime() + 10 * 60_000);
    await links.sweep();
    expect((await links.view(token, "user_owner"))).toMatchObject({ state: "pending", decision: null });
  });

  it("only the owner, from the exact origin, can read or decide", async () => {
    const { links, app } = setup();
    const { token } = await link(links);
    expect((await decide(app, token, "approve", "https://evil.example")).status).toBe(403);
    caller = "user_other";
    expect((await app.request(`/api/messaging/approvals/${token}`)).status).toBe(404);
    expect((await decide(app, token)).status).toBe(404);
    caller = null;
    expect((await app.request(`/api/messaging/approvals/${token}`)).status).toBe(401);
    expect(relay).not.toHaveBeenCalled();
  });

  it("expires a low-risk link after 24 hours and caps live links per owner", async () => {
    const { links, app } = setup();
    const { token } = await link(links);
    clock = new Date(clock.getTime() + APPROVAL_LINK_TTL_MS);
    expect(await (await app.request(`/api/messaging/approvals/${token}`)).json()).toMatchObject({ state: "expired" });
    expect((await decide(app, token)).status).toBe(409);
    for (let i = 0; i < APPROVAL_LINKS_PER_OWNER; i++) await links.create({ owner: "user_cap", machineId: "m", chatId: "chat_1", runId: "run_1", approvalId: `a${i}`, title: "t", risk: "low", channel: "telegram" });
    await expect(links.create({ owner: "user_cap", machineId: "m", chatId: "chat_1", runId: "run_1", approvalId: "over", title: "t", risk: "low", channel: "telegram" })).rejects.toMatchObject({ code: "capacity" });
  });
});

describe("Telegram sends an approval link for a run waiting on approval", () => {
  it("replies with a single-use link for a medium-risk approval", async () => {
    const config = readTelegramConfig({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_BOT_USERNAME: "matrix_os_bot",
      TELEGRAM_WEBHOOK_SECRET: "s".repeat(40), TELEGRAM_WEBHOOK_PATH_SECRET: "p".repeat(40) })!;
    const repository = createTelegramRepository(db, Buffer.alloc(32, 3), () => clock.getTime());
    const started = await repository.startLink("user_owner");
    await repository.bindStart(started.code, "42", "hamed");
    const linked = await repository.confirm("user_owner", (await repository.pending("user_owner"))!.linkId);
    const api = { sendMessage: vi.fn(async () => undefined) };
    const agent = { start: vi.fn(async () => ({ machineId: "machine_1", chatId: "chat_1", runId: "run_1" })),
      poll: vi.fn(async () => ({ state: "approval", approval: { approvalId: "approval_1", title: "Reserve the table", risk: "medium", allowedDecisions: ["approve", "decline"] } })) };
    const approvalLink = vi.fn(async () => `${origin}/approve/${"t".repeat(43)}`);
    const service = createTelegramService({ config, repository, agent: agent as never, api, enabled: async () => true, publicUrl: origin, now: () => clock.getTime(), approvalLink, logError: () => undefined });
    await repository.enqueue({ id: "tg:1", sender: "42", payload: { kind: "incoming", text: "Book the flight", username: "hamed", connectionId: linked.id }, expiresAt: clock.getTime() + 60_000 });
    for (let i = 0; i < 4; i++) await service.tick();
    expect(approvalLink).toHaveBeenCalledWith(expect.objectContaining({ owner: "user_owner", chatId: "chat_1", runId: "run_1", approval: expect.objectContaining({ approvalId: "approval_1" }) }));
    expect(api.sendMessage).toHaveBeenLastCalledWith("42", expect.stringContaining(`${origin}/approve/`));
  });

  it("sends a high-risk Telegram approval with a digest to the Matrix Chat", async () => {
    const config = readTelegramConfig({ TELEGRAM_BOT_TOKEN: `123456:${"A".repeat(35)}`, TELEGRAM_BOT_USERNAME: "matrix_os_bot",
      TELEGRAM_WEBHOOK_SECRET: "s".repeat(40), TELEGRAM_WEBHOOK_PATH_SECRET: "p".repeat(40) })!;
    const repository = createTelegramRepository(db, Buffer.alloc(32, 3), () => clock.getTime());
    const started = await repository.startLink("user_owner");
    await repository.bindStart(started.code, "42", "hamed");
    const linked = await repository.confirm("user_owner", (await repository.pending("user_owner"))!.linkId);
    const api = { sendMessage: vi.fn(async () => undefined) };
    const agent = { start: vi.fn(async () => ({ machineId: "machine_1", chatId: "chat_1", runId: "run_1" })),
      poll: vi.fn(async () => ({ state: "approval", approval: { approvalId: "approval_1", title: "Pay $310 for the flight", risk: "high", actionDigest: "d".repeat(64), allowedDecisions: ["approve", "decline"] } })) };
    const links = createApprovalLinks(db.kysely as unknown as Kysely<ApprovalLinkDatabase>, () => clock);
    const service = createTelegramService({ config, repository, agent: agent as never, api, enabled: async () => true, publicUrl: origin, now: () => clock.getTime(),
      approvalLink: createApprovalLinkIssuer(links, origin, db, {})("telegram"), logError: () => undefined });
    await repository.enqueue({ id: "tg:1", sender: "42", payload: { kind: "incoming", text: "Book the flight", username: "hamed", connectionId: linked.id }, expiresAt: clock.getTime() + 60_000 });
    for (let i = 0; i < 4; i++) await service.tick();
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls[0]![1]).toBe(`Open Matrix to review this approval.\n${origin}/open?chat=chat_1`);
  });
});
