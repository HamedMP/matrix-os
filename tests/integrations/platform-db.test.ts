import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import pg from "pg";
import type { KyselyPGlite } from "kysely-pglite";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import {
  createPlatformDb,
  type PlatformDb,
} from "../../packages/gateway/src/platform-db.js";

describe("PlatformDb", () => {
  let db: PlatformDb;
  let instance: InstanceType<typeof KyselyPGlite>;

  beforeEach(async () => {
    instance = await createTestPGlite();
    db = createPlatformDb({ dialect: instance.dialect });
    await db.migrate();
  });

  afterEach(async () => {
    await db.destroy();
  });

  it("preserves reused bind parameters in the shared Kysely query path", async () => {
    await expect(db.raw("SELECT $1::text AS first, $1::text AS second", ["bound"]))
      .resolves.toEqual({ rows: [{ first: "bound", second: "bound" }] });
  });

  describe("migrate()", () => {
    it("creates all 5 tables", async () => {
      const result = await db.raw(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name IN ('users', 'connected_services', 'user_apps', 'event_subscriptions', 'billing')
         ORDER BY table_name`,
        [],
      );
      expect(result.rows.map((r) => r.table_name)).toEqual([
        "billing",
        "connected_services",
        "event_subscriptions",
        "user_apps",
        "users",
      ]);
    });

    it("creates indexes on foreign key columns", async () => {
      const result = await db.raw(
        `SELECT indexname FROM pg_indexes
         WHERE schemaname = 'public'
           AND indexname IN ('idx_connected_services_user', 'idx_user_apps_user', 'idx_event_subs_user')
         ORDER BY indexname`,
        [],
      );
      expect(result.rows.map((r) => r.indexname)).toEqual([
        "idx_connected_services_user",
        "idx_event_subs_user",
        "idx_user_apps_user",
      ]);
    });

    it("is idempotent (can run twice)", async () => {
      await db.migrate();
      const result = await db.raw(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name = 'users'`,
        [],
      );
      expect(result.rows).toHaveLength(1);
    });
  });

  describe("users", () => {
    it("creates and retrieves a user by clerk_id", async () => {
      const user = await db.createUser({
        clerkId: "clerk_123",
        handle: "alice",
        displayName: "Alice",
        email: "alice@example.com",
        containerId: "container_abc",
      });

      expect(user.id).toBeDefined();
      expect(user.clerk_id).toBe("clerk_123");
      expect(user.handle).toBe("alice");
      expect(user.plan).toBe("free");
      expect(user.status).toBe("active");

      const found = await db.getUserByClerkId("clerk_123");
      expect(found).not.toBeNull();
      expect(found!.id).toBe(user.id);
      expect(found!.email).toBe("alice@example.com");
    });

    it("upserts a user by clerk_id for platform-owned integrations", async () => {
      const first = await db.ensureUser({
        clerkId: "clerk_vps",
        handle: "alice",
        displayName: "Alice",
        email: "alice@example.com",
        containerId: "platform:clerk_vps",
        pipedreamExternalId: "external-alice",
      });
      const second = await db.ensureUser({
        clerkId: "clerk_vps",
        handle: "alice",
        displayName: "Alice Cooper",
        email: "alice2@example.com",
        containerId: "platform:clerk_vps",
      });

      expect(second.id).toBe(first.id);
      expect(second.display_name).toBe("Alice Cooper");
      expect(second.email).toBe("alice2@example.com");
      expect(second.pipedream_external_id).toBe("external-alice");
    });

    it("retrieves a user by id", async () => {
      const user = await db.createUser({
        clerkId: "clerk_456",
        handle: "bob",
        displayName: "Bob",
        email: "bob@example.com",
        containerId: "container_def",
      });

      const found = await db.getUserById(user.id);
      expect(found).not.toBeNull();
      expect(found!.handle).toBe("bob");
    });

    it("returns null for non-existent clerk_id", async () => {
      const found = await db.getUserByClerkId("nonexistent");
      expect(found).toBeNull();
    });

    it("returns null for non-existent id", async () => {
      const found = await db.getUserById("00000000-0000-0000-0000-000000000000");
      expect(found).toBeNull();
    });

    it("enforces unique clerk_id", async () => {
      await db.createUser({
        clerkId: "clerk_dup",
        handle: "user1",
        displayName: "User 1",
        email: "u1@example.com",
        containerId: "c1",
      });
      await expect(
        db.createUser({
          clerkId: "clerk_dup",
          handle: "user2",
          displayName: "User 2",
          email: "u2@example.com",
          containerId: "c2",
        }),
      ).rejects.toThrow();
    });

    it("enforces unique handle", async () => {
      await db.createUser({
        clerkId: "clerk_a",
        handle: "samehandle",
        displayName: "A",
        email: "a@example.com",
        containerId: "ca",
      });
      await expect(
        db.createUser({
          clerkId: "clerk_b",
          handle: "samehandle",
          displayName: "B",
          email: "b@example.com",
          containerId: "cb",
        }),
      ).rejects.toThrow();
    });
  });

  describe("connected_services", () => {
    let userId: string;

    beforeEach(async () => {
      const user = await db.createUser({
        clerkId: "clerk_svc",
        handle: "svcuser",
        displayName: "Service User",
        email: "svc@example.com",
        containerId: "container_svc",
      });
      userId = user.id;
    });

    it("connects a service and lists it", async () => {
      const svc = await db.connectService({
        userId,
        service: "gmail",
        pipedreamAccountId: "pd_acc_123",
        accountLabel: "Work Gmail",
        accountEmail: "work@gmail.com",
        scopes: ["read", "send"],
      });

      expect(svc.id).toBeDefined();
      expect(svc.service).toBe("gmail");
      expect(svc.status).toBe("active");

      const list = await db.listConnectedServices(userId);
      expect(list).toHaveLength(1);
      expect(list[0].service).toBe("gmail");
      expect(list[0].account_label).toBe("Work Gmail");
      expect(list[0].account_email).toBe("work@gmail.com");
      expect(list[0].scopes).toEqual(["read", "send"]);
    });

    it("retrieves a single connected service by id", async () => {
      const svc = await db.connectService({
        userId,
        service: "github",
        pipedreamAccountId: "pd_acc_gh",
        accountLabel: "Personal GitHub",
        scopes: ["repo"],
      });

      const found = await db.getConnectedService(svc.id);
      expect(found).not.toBeNull();
      expect(found!.service).toBe("github");
      expect(found!.pipedream_account_id).toBe("pd_acc_gh");
    });

    it("disconnects a service (soft delete via status)", async () => {
      const svc = await db.connectService({
        userId,
        service: "slack",
        pipedreamAccountId: "pd_acc_sl",
        accountLabel: "Team Slack",
        scopes: ["chat:write"],
      });

      await db.disconnectService(svc.id);

      const found = await db.getConnectedService(svc.id);
      expect(found).not.toBeNull();
      expect(found!.status).toBe("revoked");

      // Should not appear in active list
      const list = await db.listConnectedServices(userId);
      expect(list).toHaveLength(0);
    });

    it("updates service status", async () => {
      const svc = await db.connectService({
        userId,
        service: "discord",
        pipedreamAccountId: "pd_acc_dc",
        accountLabel: "My Discord",
        scopes: [],
      });

      await db.updateServiceStatus(svc.id, "expired");

      const found = await db.getConnectedService(svc.id);
      expect(found!.status).toBe("expired");
    });

    it("touches service last_used_at", async () => {
      const svc = await db.connectService({
        userId,
        service: "gmail",
        pipedreamAccountId: "pd_acc_touch",
        accountLabel: "Touch Test",
        scopes: [],
      });

      expect(svc.last_used_at).toBeNull();

      await db.touchServiceUsage(svc.id);

      const found = await db.getConnectedService(svc.id);
      expect(found!.last_used_at).not.toBeNull();
    });

    it("preserves a user-renamed label on connectService upsert", async () => {
      const svc = await db.connectService({
        userId,
        service: "gmail",
        pipedreamAccountId: "pd_acc_retry",
        accountLabel: "Initial Gmail",
        accountEmail: "initial@gmail.com",
        scopes: ["read"],
      });

      await db.updateAccountLabel(svc.id, "Work Gmail");
      await db.updateServiceStatus(svc.id, "expired");

      const upserted = await db.connectService({
        userId,
        service: "gmail",
        pipedreamAccountId: "pd_acc_retry",
        accountLabel: "Webhook Gmail",
        accountEmail: "updated@gmail.com",
        scopes: ["read", "send"],
      });

      expect(upserted.inserted).toBe(false);

      const found = await db.getConnectedService(svc.id);
      expect(found).not.toBeNull();
      expect(found!.account_label).toBe("Work Gmail");
      expect(found!.account_email).toBe("updated@gmail.com");
      expect(found!.scopes).toEqual(["read", "send"]);
      expect(found!.status).toBe("active");
    });

    it("supports multiple services per user", async () => {
      await db.connectService({
        userId,
        service: "gmail",
        pipedreamAccountId: "pd_1",
        accountLabel: "Gmail 1",
        scopes: [],
      });
      await db.connectService({
        userId,
        service: "github",
        pipedreamAccountId: "pd_2",
        accountLabel: "GitHub",
        scopes: [],
      });

      const list = await db.listConnectedServices(userId);
      expect(list).toHaveLength(2);
    });

    it("cascades delete when user is removed", async () => {
      await db.connectService({
        userId,
        service: "gmail",
        pipedreamAccountId: "pd_cascade",
        accountLabel: "Cascade Test",
        scopes: [],
      });

      await db.raw("DELETE FROM users WHERE id = $1", [userId]);

      const list = await db.raw(
        "SELECT * FROM connected_services WHERE user_id = $1",
        [userId],
      );
      expect(list.rows).toHaveLength(0);
    });
  });

  describe("user_apps", () => {
    let userId: string;

    beforeEach(async () => {
      const user = await db.createUser({
        clerkId: "clerk_apps",
        handle: "appuser",
        displayName: "App User",
        email: "apps@example.com",
        containerId: "container_apps",
      });
      userId = user.id;
    });

    it("creates and lists user apps", async () => {
      const app = await db.createUserApp({
        userId,
        name: "My Email App",
        slug: "my-email-app",
        description: "Sends emails",
        servicesUsed: ["gmail"],
      });

      expect(app.id).toBeDefined();
      expect(app.name).toBe("My Email App");
      expect(app.slug).toBe("my-email-app");
      expect(app.services_used).toEqual(["gmail"]);

      const list = await db.listUserApps(userId);
      expect(list).toHaveLength(1);
      expect(list[0].slug).toBe("my-email-app");
    });

    it("retrieves a single app by id", async () => {
      const app = await db.createUserApp({
        userId,
        name: "Calendar Bot",
        slug: "calendar-bot",
        servicesUsed: ["google_calendar"],
      });

      const found = await db.getUserApp(app.id);
      expect(found).not.toBeNull();
      expect(found!.name).toBe("Calendar Bot");
      expect(found!.description).toBeNull();
    });

    it("returns null for non-existent app", async () => {
      const found = await db.getUserApp("00000000-0000-0000-0000-000000000000");
      expect(found).toBeNull();
    });

    it("upserts on duplicate (user_id, slug)", async () => {
      await db.createUserApp({
        userId,
        name: "Version 1",
        slug: "my-app",
        servicesUsed: ["gmail"],
      });

      const updated = await db.createUserApp({
        userId,
        name: "Version 2",
        slug: "my-app",
        servicesUsed: ["gmail", "slack"],
      });

      expect(updated.name).toBe("Version 2");
      expect(updated.services_used).toEqual(["gmail", "slack"]);

      const list = await db.listUserApps(userId);
      expect(list).toHaveLength(1);
    });

    it("supports multiple apps per user", async () => {
      await db.createUserApp({ userId, name: "App 1", slug: "app-1", servicesUsed: [] });
      await db.createUserApp({ userId, name: "App 2", slug: "app-2", servicesUsed: [] });

      const list = await db.listUserApps(userId);
      expect(list).toHaveLength(2);
    });

    it("cascades delete when user is removed", async () => {
      await db.createUserApp({ userId, name: "Cascade", slug: "cascade", servicesUsed: [] });
      await db.raw("DELETE FROM users WHERE id = $1", [userId]);

      const result = await db.raw("SELECT * FROM user_apps WHERE user_id = $1", [userId]);
      expect(result.rows).toHaveLength(0);
    });
  });

  describe("event_subscriptions", () => {
    let userId: string;

    beforeEach(async () => {
      const user = await db.createUser({
        clerkId: "clerk_events",
        handle: "eventuser",
        displayName: "Event User",
        email: "events@example.com",
        containerId: "container_events",
      });
      userId = user.id;
    });

    it("creates and lists subscriptions", async () => {
      const sub = await db.createEventSubscription({
        userId,
        service: "gmail",
        eventType: "new_email",
      });

      expect(sub.id).toBeDefined();
      expect(sub.service).toBe("gmail");
      expect(sub.event_type).toBe("new_email");
      expect(sub.status).toBe("active");

      const list = await db.listEventSubscriptions(userId);
      expect(list).toHaveLength(1);
      expect(list[0].event_type).toBe("new_email");
    });

    it("deletes a subscription", async () => {
      const sub = await db.createEventSubscription({
        userId,
        service: "github",
        eventType: "new_pr",
      });

      await db.deleteEventSubscription(sub.id);

      const list = await db.listEventSubscriptions(userId);
      expect(list).toHaveLength(0);
    });

    it("supports multiple subscriptions per user", async () => {
      await db.createEventSubscription({ userId, service: "gmail", eventType: "new_email" });
      await db.createEventSubscription({ userId, service: "slack", eventType: "new_message" });

      const list = await db.listEventSubscriptions(userId);
      expect(list).toHaveLength(2);
    });
  });

  describe("raw()", () => {
    it("executes a zero-param query (explicit empty array)", async () => {
      // params is REQUIRED on the new signature -- the no-params overload
      // was a SQL injection sink. Callers pass `[]` for queries without
      // placeholders, which forces them to stop and think about whether
      // any values SHOULD have been parameterized.
      const result = await db.raw("SELECT 1 + 1 AS sum", []);
      expect(result.rows[0].sum).toBe(2);
    });

    it("supports parameterized queries", async () => {
      const result = await db.raw("SELECT $1::text AS name", ["Matrix"]);
      expect(result.rows[0].name).toBe("Matrix");
    });
  });
});

it.each(["unused", "failed lookup"])("closes the owned PostgreSQL pool once (%s)", async (mode) => {
  const unavailable = new Error("database unavailable");
  const connect = vi.spyOn(pg.Pool.prototype, "connect").mockRejectedValue(unavailable);
  const end = vi.spyOn(pg.Pool.prototype, "end");
  try {
    const db = createPlatformDb("postgresql://localqa@127.0.0.1/platform_test");
    if (mode === "failed lookup") {
      await expect(db.getUserByClerkId("test")).rejects.toThrow(unavailable);
    }
    await expect(db.destroy()).resolves.toBeUndefined();
    expect(end).toHaveBeenCalledTimes(1);
  } finally {
    connect.mockRestore();
    end.mockRestore();
  }
});
