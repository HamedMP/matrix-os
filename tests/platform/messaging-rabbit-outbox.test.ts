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
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { migrateMessagingV2 } from "../../packages/platform/src/database/migrations/messaging-v2.js";
import { createRabbitOutbox, NOTIFY_PER_HOUR, type RabbitOutboxDatabase } from "../../packages/platform/src/messaging-rabbit/outbox.js";
import { createNotifyRoutes, createRabbitNotifier } from "../../packages/platform/src/messaging-rabbit/notify-routes.js";
import { quietUntil } from "../../packages/platform/src/messaging-rabbit/quiet-hours.js";
import { createMessagingFeatureGate } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";

let db: PlatformDB;
let clock: Date;
const owner = "user_owner";
const ping = (dedupeKey: string, kind: "reminder" | "done" | "needs_you" = "reminder") => ({ kind, text: `Ping ${dedupeKey}`, dedupeKey });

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
    return new Hono().route("/", createNotifyRoutes({ outbox: outbox(), gate: createMessagingFeatureGate({ env: { MATRIX_FLAGS: flags } }),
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
});
