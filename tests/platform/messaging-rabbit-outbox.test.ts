/**
 * Spec 2795 C4 (R-W6, Figma 41.2) on a real platform database. Outcomes: a ping during quiet hours waits
 * until they end; the 4th ping in an hour waits; "message first" off stores nothing; a repeated dedupeKey
 * is dropped for 7 days; WhatsApp is used when it can deliver, else Telegram, else nothing; pings expire
 * after 24 h; the owner comes from the machine's credentials, never from the body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Kysely } from "kysely";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { createRabbitOutbox, NOTIFY_PER_HOUR, type RabbitOutboxDatabase } from "../../packages/platform/src/messaging-rabbit/outbox.js";
import { createNotifyRoutes, createRabbitNotifier } from "../../packages/platform/src/messaging-rabbit/notify-routes.js";
import { quietUntil } from "../../packages/platform/src/messaging-rabbit/quiet-hours.js";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import { buildPlatformSyncVerificationToken, buildPlatformVerificationToken } from "../../packages/platform/src/platform-token.js";
import { createConfiguredWhatsAppRuntime } from "../../packages/platform/src/whatsapp/startup.js";
import { AccountDeletionRepository } from "../../packages/platform/src/account-deletion/repository.js";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { createRealCollaborationTestDatabase } from "../gateway/collaboration-test-support.js";

let db: PlatformDB;
let clock: Date;
const owner = "user_owner";
const ping = (dedupeKey: string, kind: "reminder" | "done" | "needs_you" = "reminder") => ({ kind, text: `Ping ${dedupeKey}`, dedupeKey });
const notifySecret = "test-platform-notify-secret-32-bytes";
const notifyMachine = { handle: "notify-owner", machineId: "12345678-1234-4234-8234-123456789abc", runtimeSlot: "primary" };
const notifyIdentityHeaders = { "x-matrix-handle": notifyMachine.handle, "x-matrix-machine-id": notifyMachine.machineId, "x-matrix-runtime-slot": notifyMachine.runtimeSlot };
const notifyEpoch = 2;

beforeEach(async () => {
  clock = new Date("2026-12-08T12:00:00Z");
  ({ db } = await createTestPlatformDb());
  await migrateMessagingV2(db.kysely as never);
});
afterEach(async () => { await destroyTestPlatformDb(db); });
const outbox = () => createRabbitOutbox(db.kysely as unknown as Kysely<RabbitOutboxDatabase>, Buffer.alloc(32, 5), () => clock);
async function preferences(o: ReturnType<typeof outbox>, overrides: object = {}) {
  await o.updatePreferences(owner, { voiceReplies: true, messageFirst: true, askBeforeActing: true, quietStart: "22:00", quietEnd: "08:00", timezone: "Europe/Berlin", baseRevision: 0, ...overrides });
}

describe("mounted notification ingress", () => {
  async function seedMachine() {
    await insertUserMachine(db, { ...notifyMachine, clerkUserId: owner, status: "running",
      activationState: "authorized", runtimeTokenEpoch: notifyEpoch, provisionedAt: clock.toISOString() });
  }
  async function submitNotification(token: string, headers = notifyIdentityHeaders, env: NodeJS.ProcessEnv = {}) {
    const runtime = createConfiguredWhatsAppRuntime({ db, env: {
      PLATFORM_SECRET: notifySecret, PLATFORM_JWT_SECRET: "j".repeat(32), MATRIX_FLAGS: "all", ...env,
    } });
    try {
      return await runtime.routes.request("/internal/messaging/notify", {
        method: "POST", headers: { ...headers, authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(ping("mounted-notify")),
      });
    } finally { await runtime.shutdown(); }
  }
  const rows = () => (db.kysely as unknown as Kysely<RabbitOutboxDatabase>)
    .selectFrom("messaging_rabbit_outbox").select(["owner", "dedupe_key"]).execute();

  it("refuses a legacy handle credential on notification ingress", async () => {
    await seedMachine();
    expect((await submitNotification(buildPlatformVerificationToken(notifyMachine.handle, notifySecret))).status).toBe(401);
    expect(await rows()).toEqual([]);
  });

  it("admits the current sync runtime token for its exact machine and slot", async () => {
    await seedMachine();
    const token = buildPlatformSyncVerificationToken(notifyMachine, notifySecret, notifyEpoch);
    const oldEpoch = buildPlatformSyncVerificationToken(notifyMachine, notifySecret, notifyEpoch - 1);
    expect((await submitNotification(oldEpoch)).status).toBe(401);
    expect((await submitNotification(token, { ...notifyIdentityHeaders, "x-matrix-machine-id": "" })).status).toBe(401);
    expect((await submitNotification(token, { ...notifyIdentityHeaders, "x-matrix-runtime-slot": "secondary" })).status).toBe(401);
    const response = await submitNotification(token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "queued" });
    expect(await rows()).toEqual([{ owner, dedupe_key: "mounted-notify" }]);
  });

  it("blocks an authenticated machine from enqueueing new notifications once account deletion is scheduled", async () => {
    await seedMachine();
    const secret = "test-account-deletion-secret-32-bytes";
    await new AccountDeletionRepository(db.kysely, { secret, now: () => clock }).accept({ clerkUserId: owner, appleTokens: [] }, false);
    const token = buildPlatformSyncVerificationToken(notifyMachine, notifySecret, notifyEpoch);

    expect((await submitNotification(token, notifyIdentityHeaders, { ACCOUNT_DELETION_SECRET: secret })).status).toBe(409);
    expect(await rows()).toEqual([]);
  });
});

describe("quiet hours", () => {
  it("defers inside a window that crosses midnight and passes outside it", () => {
    const prefs = { quietStart: "22:00", quietEnd: "08:00", timezone: "Europe/Berlin" };
    // 23:00 in Berlin (22:00 UTC in winter) waits until 08:00 Berlin (07:00 UTC).
    expect(quietUntil(new Date("2026-12-08T22:00:00Z"), prefs)?.toISOString()).toBe("2026-12-09T07:00:00.000Z");
    expect(quietUntil(new Date("2026-12-08T12:00:00Z"), prefs)).toBeNull();
    expect(quietUntil(new Date("2026-12-08T12:00:00Z"), { ...prefs, quietEnd: "22:00" })).toBeNull();
  });
});

describe("rabbit outbox (R-W6)", () => {
  it("counts an in-flight notification against the owner's hourly limit across workers", async () => {
    const fixture = process.env.MATRIX_TEST_POSTGRES_URL ? await createRealCollaborationTestDatabase() : null;
    try {
      if (fixture) await migrateMessagingV2(fixture.db as never);
      const database = (fixture?.db ?? db.kysely) as unknown as Kysely<RabbitOutboxDatabase>;
      const worker = () => createRabbitOutbox(database, Buffer.alloc(32, 5), () => clock);
      const o = worker();
      await preferences(o);
      for (let index = 0; index < NOTIFY_PER_HOUR - 1; index++) {
        await o.enqueue(owner, ping(`sent-${index}`));
        const item = await o.claim();
        if (!item) throw new Error("Missing notification");
        await o.settle(item.id, { status: "sent", channel: "whatsapp" });
      }
      await o.enqueue(owner, ping("next"));
      await o.enqueue(owner, ping("extra"));
      // PGlite uses a single SQL connection. PostgreSQL exercises independent transactions.
      const claims = fixture ? await Promise.all([worker().claim(), worker().claim()])
        : [await worker().claim(), await worker().claim()];
      expect(claims.filter(Boolean)).toHaveLength(1);
    } finally {
      await fixture?.destroy();
    }
  });

  it("sends a 23:00 ping at 08:00 owner time", async () => {
    const o = outbox();
    await preferences(o);
    clock = new Date("2026-12-08T22:00:00Z");
    expect(await o.enqueue(owner, ping("late"))).toBe("queued");
    expect(await o.claim()).toBeNull();
    clock = new Date("2026-12-09T06:59:00Z");
    expect(await o.claim()).toBeNull();
    clock = new Date("2026-12-09T07:00:00Z");
    expect(await o.claim()).toMatchObject({ owner, text: "Ping late" });
  });

  it("defers the 4th ping in an hour and drops a repeated dedupeKey for 7 days", async () => {
    const o = outbox();
    await preferences(o);
    for (let i = 0; i < NOTIFY_PER_HOUR; i++) {
      await o.enqueue(owner, ping(`p${i}`));
      const item = await o.claim();
      await o.settle(item!.id, { status: "sent", channel: "telegram" });
      clock = new Date(clock.getTime() + 60_000);
    }
    expect(await o.enqueue(owner, ping("p3"))).toBe("queued");
    expect(await o.claim()).toBeNull();
    clock = new Date(clock.getTime() + 3_600_000);
    expect(await o.claim()).toMatchObject({ text: "Ping p3" });
    expect(await o.enqueue(owner, ping("p0"))).toBe("duplicate");
    clock = new Date(clock.getTime() + 7 * 86_400_000 + 1);
    await o.sweep();
    expect(await o.enqueue(owner, ping("p0"))).toBe("queued");
  });

  it("stores nothing when the owner turned message first off, and drops pings after 24 h", async () => {
    const o = outbox();
    await preferences(o, { messageFirst: false });
    expect(await o.enqueue(owner, ping("off"))).toBe("disabled");
    await o.updatePreferences(owner, { voiceReplies: true, messageFirst: true, askBeforeActing: true, quietStart: "00:00", quietEnd: "23:59", timezone: "UTC", baseRevision: 1 });
    expect(await o.enqueue(owner, ping("stale"))).toBe("queued");
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    expect(await o.claim()).toBeNull();
  });

  it("quarantines a ping sealed under a key it no longer has and still sends the next one (codex P1-10)", async () => {
    const kysely = db.kysely as unknown as Kysely<RabbitOutboxDatabase>;
    const before = createRabbitOutbox(kysely, Buffer.alloc(32, 7), () => clock);
    await preferences(before);
    expect(await before.enqueue(owner, ping("old-key"))).toBe("queued");
    // The payload key was rotated without keeping the old one.
    const o = outbox();
    clock = new Date(clock.getTime() + 1_000);
    expect(await o.enqueue("user_other", ping("new-key"))).toBe("queued");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const sent: string[] = [];
    const notifier = createRabbitNotifier({ outbox: o, deliver: async (item) => { sent.push(item.text); return { status: "sent", channel: "telegram" }; } });
    await notifier.tick();
    await notifier.shutdown();
    expect(sent).toEqual(["Ping new-key"]);
    expect(warn).toHaveBeenCalledWith("[messaging] rabbit ping unreadable; quarantined", expect.any(String));
    warn.mockRestore();
    const rows = await kysely.selectFrom("messaging_rabbit_outbox").select(["dedupe_key", "state", "reason", "payload_cipher"]).orderBy("created_at").execute();
    expect(rows).toEqual([{ dedupe_key: "old-key", state: "dropped", reason: "unreadable", payload_cipher: "" },
      { dedupe_key: "new-key", state: "sent", reason: null, payload_cipher: "" }]);
    // Nothing is left to reselect on the next tick.
    expect(await o.claim()).toBeNull();
  });

  it("reads a ping sealed under a previous key and records each row's key id (codex P1-10)", async () => {
    const kysely = db.kysely as unknown as Kysely<RabbitOutboxDatabase>;
    const oldKey = Buffer.alloc(32, 7);
    const before = createRabbitOutbox(kysely, oldKey, () => clock);
    await preferences(before);
    await before.enqueue(owner, ping("before-rotation"));
    const rotated = createRabbitOutbox(kysely, { current: Buffer.alloc(32, 5), previous: [oldKey] }, () => clock);
    await rotated.enqueue("user_other", ping("after-rotation"));
    const ids = await kysely.selectFrom("messaging_rabbit_outbox").select(["dedupe_key", "key_id"]).orderBy("created_at").execute();
    expect(ids.map((row) => row.key_id)).toEqual([expect.stringMatching(/^[a-f0-9]{16}$/), expect.stringMatching(/^[a-f0-9]{16}$/)]);
    expect(ids[0]!.key_id).not.toBe(ids[1]!.key_id);
    const texts = [(await rotated.claim())?.text, (await rotated.claim())?.text].sort();
    expect(texts).toEqual(["Ping after-rotation", "Ping before-rotation"]);
  });

  it("uses WhatsApp when it can deliver, otherwise Telegram, otherwise nothing", async () => {
    const o = outbox();
    await preferences(o);
    const sent: string[] = [];
    let whatsappOpen = true;
    let telegramLinked = true;
    const notifier = createRabbitNotifier({ outbox: o, deliver: async (item) => {
      if (whatsappOpen) { sent.push(`whatsapp:${item.text}`); return { status: "sent", channel: "whatsapp" }; }
      if (telegramLinked) { sent.push(`telegram:${item.text}`); return { status: "sent", channel: "telegram" }; }
      return { status: "no_channel" };
    } });
    await o.enqueue(owner, ping("a")); await notifier.tick();
    whatsappOpen = false; await o.enqueue(owner, ping("b")); await notifier.tick();
    telegramLinked = false; await o.enqueue(owner, ping("c")); await notifier.tick();
    await notifier.shutdown();
    expect(sent).toEqual(["whatsapp:Ping a", "telegram:Ping b"]);
  });
});

describe("notify and preference routes", () => {
  function app(machine: { ownerId: string } | null, flags = "all") {
    return new Hono().route("/", createNotifyRoutes({ db, env: {}, outbox: outbox(), gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } }),
      publicOrigin: "https://app.matrix-os.com", authenticateMachine: async () => machine, resolveOwner: async () => owner }));
  }
  const notify = (routes: Hono, body: unknown) => routes.request("/internal/messaging/notify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("takes the owner from the machine, refuses unauthenticated callers and answers 503 while off", async () => {
    expect((await notify(app(null), ping("x"))).status).toBe(401);
    expect(await (await notify(app({ ownerId: owner }), ping("x"))).json()).toEqual({ status: "queued" });
    expect((await notify(app({ ownerId: owner }), { ...ping("y"), owner: "user_other" })).status).toBe(422);
    expect((await notify(app({ ownerId: owner }, "studio_v2"), ping("z"))).status).toBe(503);
  });

  it("reads defaults and saves preferences with a revision check from the exact origin", async () => {
    const routes = app({ ownerId: owner });
    expect(await (await routes.request("/api/messaging/rabbit/preferences")).json()).toMatchObject({ messageFirst: true, quietStart: "22:00", quietEnd: "08:00", revision: 0 });
    const put = (baseRevision: number, origin = "https://app.matrix-os.com") => routes.request("/api/messaging/rabbit/preferences", { method: "PUT",
      headers: { "content-type": "application/json", origin }, body: JSON.stringify({ voiceReplies: false, messageFirst: true, askBeforeActing: true,
        quietStart: "23:00", quietEnd: "07:00", timezone: "Europe/Stockholm", baseRevision }) });
    expect((await put(0, "https://evil.example")).status).toBe(403);
    expect(await (await put(0)).json()).toMatchObject({ quietStart: "23:00", revision: 1 });
    expect((await put(0)).status).toBe(409);
  });

  it("writes and reads back preferences on the connection held by account deletion admission", async () => {
    const root = db.executor;
    const rootInserts = vi.spyOn(root, "insertInto");
    const rootReads = vi.spyOn(root, "selectFrom");
    const runtime = createConfiguredWhatsAppRuntime({ db,
      clerkAuth: createClerkAuth({ verifyToken: async () => ({ sub: owner }) }),
      env: { PLATFORM_JWT_SECRET: "j".repeat(32), ACCOUNT_DELETION_SECRET: "test-account-deletion-secret-32-bytes", MATRIX_FLAGS: "all" },
    });
    try {
      const response = await runtime.routes.request("/api/messaging/rabbit/preferences", { method: "PUT",
        headers: { "content-type": "application/json", origin: "https://app.matrix-os.com", authorization: "Bearer session" },
        body: JSON.stringify({ voiceReplies: false, messageFirst: true, askBeforeActing: true,
          quietStart: "23:00", quietEnd: "07:00", timezone: "Europe/Stockholm", baseRevision: 0 }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ quietStart: "23:00", revision: 1 });
      expect(rootInserts).not.toHaveBeenCalledWith("messaging_rabbit_preferences");
      expect(rootReads).not.toHaveBeenCalledWith("messaging_rabbit_preferences");
    } finally {
      rootInserts.mockRestore();
      rootReads.mockRestore();
      await runtime.shutdown();
    }
  });
});
