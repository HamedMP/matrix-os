/**
 * Spec 2795 C1 (R-W1-R-W3, Figma 41.1) on a real platform database and the real WhatsApp
 * repository + service. Outcomes: the owner links by sending Matrix's code first from the
 * declared EEA number; a code from any other number is rejected and counts toward 5 attempts;
 * non-EEA numbers are refused with a Telegram pointer; Matrix never messages first; with the
 * kill switch off or unknown nothing is admitted, processed or sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { AccountDeletionRepository } from "../../packages/platform/src/account-deletion/repository.js";
import { isWhatsAppSenderAllowed, readWhatsAppConfig } from "../../packages/platform/src/whatsapp/config.js";
import { createWhatsAppRepository } from "../../packages/platform/src/whatsapp/repository.js";
import { createWhatsAppService, WHATSAPP_CODE_REJECTED_TEXT, WHATSAPP_LINKED_TEXT } from "../../packages/platform/src/whatsapp/service.js";
import { createWhatsAppMatrixCodeLinks, maskNumber, MATRIX_CODE_TTL_MS, MatrixCodeLinkError, normalizeMatrixCode } from "../../packages/platform/src/whatsapp/matrix-code-link.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { createRabbitLinkRoutes } from "../../packages/platform/src/messaging-rabbit/link-routes.js";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import type { WhatsAppMessage } from "../../packages/platform/src/whatsapp/cloud-api.js";

const declared = "4915112342210";
const other = "4915199990000";
const owner = "user_owner";
const config = readWhatsAppConfig({ WHATSAPP_APP_SECRET: "app-secret", WHATSAPP_VERIFY_TOKEN: "verify-token", WHATSAPP_ACCESS_TOKEN: "private-token",
  WHATSAPP_PHONE_NUMBER_ID: "123456", WHATSAPP_GRAPH_API_VERSION: "v25.0", WHATSAPP_ENCRYPTION_KEY: "a".repeat(64),
  WHATSAPP_PUBLIC_URL: "https://app.example.com", WHATSAPP_ALLOWED_SENDERS: declared, WHATSAPP_ADMISSION_MODE: "eea_selfserve" })!;

let db: PlatformDB;
let now: number;
const send = vi.fn();
const agent = { start: vi.fn(), poll: vi.fn() };
const message = (sender: string, text: string, id: string): WhatsAppMessage =>
  ({ id, sender, type: "text", text, timestamp: Math.floor(now / 1000) } as WhatsAppMessage);

beforeEach(async () => {
  vi.resetAllMocks();
  now = Date.UTC(2026, 11, 8, 2);
  ({ db } = await createTestPlatformDb());
  await migrateMessagingV2(db.kysely as never);
  send.mockResolvedValue("wamid.reply");
});
afterEach(async () => { await destroyTestPlatformDb(db); });

function runtime(enabled: () => Promise<boolean> = async () => true) {
  const repository = createWhatsAppRepository(db, config.encryptionKey, () => now);
  const codes = createWhatsAppMatrixCodeLinks(db, config.encryptionKey, () => now);
  const service = createWhatsAppService({ config, repository, agent, send, react: async () => undefined, now: () => now, enabled, codes, logError: () => undefined });
  return { repository, codes, service };
}
async function drain(service: ReturnType<typeof runtime>["service"]) { for (let i = 0; i < 6; i++) await service.tick(); }

describe("Matrix-code WhatsApp linking (R-W3)", () => {
  it("links when the declared number sends the code first, and says so once", async () => {
    const { codes, service, repository } = runtime();
    const { code, expiresAt } = await codes.start(owner, declared);
    expect(code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
    expect(expiresAt).toBe(now + MATRIX_CODE_TTL_MS);
    // Matrix never sends the first WhatsApp message during linking.
    await drain(service);
    expect(send).not.toHaveBeenCalled();
    await service.ingest([message(declared, ` ${code.toLowerCase().replace("-", "")} `, "wamid.1")]);
    await drain(service);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(declared, WHATSAPP_LINKED_TEXT);
    expect(await repository.getConnection(owner)).toMatchObject({ owner, sender: declared });
    expect(await codes.pending(owner)).toBeNull();
  });

  it("rejects a code from another number, counts the attempt, and blocks after five", async () => {
    const { codes, service, repository } = runtime();
    const { code } = await codes.start(owner, declared);
    for (let i = 0; i < 5; i++) expect(await codes.redeem(other, code)).toEqual({ status: "rejected" });
    // Even the right number cannot use a blocked code.
    expect(await codes.redeem(declared, code)).toEqual({ status: "rejected" });
    expect(await repository.getConnection(owner)).toBeNull();
    const attempts = await sql<{ attempts: number; state: string }>`SELECT attempts, state FROM whatsapp_link_challenges WHERE direction = 'matrix_code'`.execute(db.kysely);
    expect(attempts.rows).toEqual([{ attempts: 5, state: "blocked" }]);
    await service.ingest([message(declared, code, "wamid.2")]);
    await drain(service);
    expect(send).toHaveBeenCalledWith(declared, WHATSAPP_CODE_REJECTED_TEXT);
  });

  it("issues no code for an EEA number the allowlist would drop at the webhook (codex P1-7)", async () => {
    const allowlist = { ...config, admissionMode: "allowlist" as const };
    const codes = createWhatsAppMatrixCodeLinks(db, config.encryptionKey, () => now, (phone) => isWhatsAppSenderAllowed(allowlist, phone));
    await expect(codes.start(owner, other)).rejects.toMatchObject({ code: "not_eligible" });
    const rows = await sql<{ count: string }>`SELECT count(*)::text AS count FROM whatsapp_link_challenges`.execute(db.kysely);
    expect(rows.rows[0]?.count).toBe("0");
    // A number on the allowlist still gets a code that the webhook then admits and redeems.
    const { code } = await codes.start(owner, declared);
    expect(await codes.redeem(declared, code)).toMatchObject({ status: "linked", owner });
  });

  it("counts a wrong code from the declared number against its live challenge and blocks after five (codex P1-7)", async () => {
    const { codes, repository } = runtime();
    const { code } = await codes.start(owner, declared);
    const wrong = code === "AAA-AAA" ? "BBB-BBB" : "AAA-AAA";
    for (let i = 0; i < 4; i++) expect(await codes.redeem(declared, wrong)).toEqual({ status: "rejected" });
    const after4 = await sql<{ attempts: number; state: string }>`SELECT attempts, state FROM whatsapp_link_challenges WHERE direction = 'matrix_code'`.execute(db.kysely);
    expect(after4.rows).toEqual([{ attempts: 4, state: "claimed" }]);
    expect(await codes.redeem(declared, wrong)).toEqual({ status: "rejected" });
    // The fifth wrong guess blocks the challenge: the right code no longer links.
    expect(await codes.redeem(declared, code)).toEqual({ status: "rejected" });
    expect(await repository.getConnection(owner)).toBeNull();
    const blocked = await sql<{ attempts: number; state: string }>`SELECT attempts, state FROM whatsapp_link_challenges WHERE direction = 'matrix_code'`.execute(db.kysely);
    expect(blocked.rows).toEqual([{ attempts: 5, state: "blocked" }]);
  });

  it("expires a code after 10 minutes and accepts it once", async () => {
    const { codes } = runtime();
    const first = await codes.start(owner, declared);
    now += MATRIX_CODE_TTL_MS;
    expect(await codes.redeem(declared, first.code)).toEqual({ status: "rejected" });
    const second = await codes.start(owner, declared);
    expect(await codes.redeem(declared, second.code)).toMatchObject({ status: "linked", owner });
    expect(await codes.redeem(declared, second.code)).toEqual({ status: "rejected" });
  });

  it("does not redeem an unexpired code once the owner requests account deletion", async () => {
    const secret = "test-deletion-secret-of-at-least-32-bytes";
    const clock = () => now;
    const codes = createWhatsAppMatrixCodeLinks(db, config.encryptionKey, clock, undefined, { ACCOUNT_DELETION_SECRET: secret });
    const deletion = new AccountDeletionRepository(db.kysely, { secret, now: () => new Date(now) });
    const { code } = await codes.start(owner, declared);
    await deletion.accept({ clerkUserId: owner, appleTokens: [] }, false);

    expect(await codes.redeem(declared, code)).toEqual({ status: "rejected" });
    expect(await runtime().repository.getConnection(owner)).toBeNull();
    expect(await codes.pending(owner)).toMatchObject({ expiresAt: now + MATRIX_CODE_TTL_MS });
  });

  it("refuses non-EEA numbers at linking and a number already linked", async () => {
    const { codes } = runtime();
    await expect(codes.start(owner, "14155550100")).rejects.toMatchObject({ code: "not_eligible" });
    await codes.redeem(declared, (await codes.start(owner, declared)).code);
    await expect(codes.start("user_other", declared)).rejects.toBeInstanceOf(MatrixCodeLinkError);
  });

  it("reads codes and masks numbers safely", () => {
    expect(normalizeMatrixCode("k7q-4md")).toBe("K7Q-4MD");
    expect(normalizeMatrixCode("hello there")).toBeNull();
    expect(normalizeMatrixCode("K0Q-4MD")).toBeNull();
    expect(maskNumber(declared)).toBe("+49 •••• 2210");
    expect(maskNumber("353871234567")).toBe("+353 •••• 4567");
  });
});

describe("WhatsApp kill switch (R-W1, Q14)", () => {
  it("admits, processes and sends nothing while off", async () => {
    let on = true;
    const { codes, service } = runtime(async () => on);
    const { code } = await codes.start(owner, declared);
    on = false;
    await service.ingest([message(declared, code, "wamid.3")]);
    await drain(service);
    expect(send).not.toHaveBeenCalled();
    expect(agent.start).not.toHaveBeenCalled();
    const jobs = await sql<{ count: string }>`SELECT count(*)::text AS count FROM whatsapp_jobs`.execute(db.kysely);
    expect(jobs.rows[0]?.count).toBe("0");
  });

  it("drops already queued work without sending when switched off mid-flight", async () => {
    let on = true;
    const { codes, service } = runtime(async () => on);
    await service.ingest([message(declared, (await codes.start(owner, declared)).code, "wamid.4")]);
    on = false;
    await drain(service);
    expect(send).not.toHaveBeenCalled();
  });

  it("treats an unknown flag as off: the platform gate with no flags configured admits nothing", async () => {
    const gate = createMessagingFeatureGate({ env: {} });
    const { codes, service } = runtime(() => gate.isEnabled("messaging_whatsapp_rabbit", "platform:whatsapp"));
    await service.ingest([message(declared, (await codes.start(owner, declared)).code, "wamid.5")]);
    await drain(service);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("Rabbit link routes (Settings 41.1)", () => {
  function routes(flags = "all", resolved: string | null = owner) {
    const { codes, repository } = runtime();
    return new Hono().route("/", createRabbitLinkRoutes({ resolveOwner: async () => resolved, gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } }),
      publicOrigin: "https://app.matrix-os.com", now: () => new Date(now),
      whatsapp: { codes, getConnection: repository.getConnection, disconnect: repository.disconnect, businessNumber: "4930123456" } }));
  }
  const post = (app: Hono, body: unknown, origin = "https://app.matrix-os.com") => app.request("/api/messaging/rabbit/whatsapp/link",
    { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });

  it("starts a code with a wa.me link prefilled, then shows linking, then linked", async () => {
    const app = routes();
    const started = await post(app, { phone: "+49 151 1234 2210" });
    expect(started.status).toBe(200);
    const body = await started.json();
    expect(body.deepLink).toBe(`https://wa.me/4930123456?text=${encodeURIComponent(body.code)}`);
    expect(await (await app.request("/api/messaging/rabbit/whatsapp")).json()).toMatchObject({ state: "linking", maskedHandle: "+49 •••• 2210", region: "eea_only" });
    await runtime().codes.redeem(declared, body.code);
    const linked = await (await app.request("/api/messaging/rabbit/whatsapp")).json();
    expect(linked).toMatchObject({ state: "linked", expiresAt: null });
    const removed = await app.request(`/api/messaging/rabbit/whatsapp/connection?connectionId=${linked.connectionId}`, { method: "DELETE", headers: { origin: "https://app.matrix-os.com" } });
    expect(removed.status).toBe(204);
    expect(await (await app.request("/api/messaging/rabbit/whatsapp")).json()).toMatchObject({ state: "not_linked" });
  });

  it("keeps a replacement link when another Settings tab submits an old unlink", async () => {
    const app = routes();
    const { codes, repository } = runtime();
    const first = await codes.start(owner, declared);
    await codes.redeem(declared, first.code);
    const previous = await repository.getConnection(owner);
    await repository.disconnect(owner);
    const second = await codes.start(owner, declared);
    await codes.redeem(declared, second.code);
    const replacement = await repository.getConnection(owner);
    expect(replacement?.id).not.toBe(previous?.id);
    const response = await app.request(`/api/messaging/rabbit/whatsapp/connection?connectionId=${previous?.id}`,
      { method: "DELETE", headers: { origin: "https://app.matrix-os.com" } });
    expect(response.status).toBe(409);
    expect(await repository.getConnection(owner)).toEqual(replacement);
  });

  it("refuses a foreign Origin, a signed-out caller, non-EEA numbers, and answers 503 while off", async () => {
    expect((await post(routes(), { phone: declared }, "https://evil.example")).status).toBe(403);
    expect((await post(routes("all", null), { phone: declared })).status).toBe(401);
    const nonEea = await post(routes(), { phone: "+1 415 555 0100" });
    expect(nonEea.status).toBe(403);
    expect(await nonEea.json()).toEqual({ error: "forbidden" });
    const off = await routes("studio_v2,studio_v2_messaging").request("/api/messaging/rabbit/whatsapp");
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: "unavailable" });
  });
});
