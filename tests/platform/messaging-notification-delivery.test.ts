import { sql, type Kysely } from "kysely";
import { expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { createRabbitOutbox, type RabbitOutboxDatabase } from "../../packages/platform/src/messaging-rabbit/outbox.js";
import { createConfiguredWhatsAppRuntime, payloadKeyFor } from "../../packages/platform/src/whatsapp/startup.js";
import { createTestPlatformDb, destroyTestPlatformDb } from "./platform-db-test-helper.js";

const owner = "user_owner";
const sender = "46701234567";
const env = {
  MATRIX_FLAGS: "all", PLATFORM_JWT_SECRET: "s".repeat(32), CLERK_PUBLISHABLE_KEY: "pk_test_example",
  WHATSAPP_APP_SECRET: "test-app-secret", WHATSAPP_VERIFY_TOKEN: "test-verify-token", WHATSAPP_ACCESS_TOKEN: "test-access-token",
  WHATSAPP_PHONE_NUMBER_ID: "123456789", WHATSAPP_GRAPH_API_VERSION: "v25.0", WHATSAPP_ENCRYPTION_KEY: "a".repeat(64),
  WHATSAPP_PUBLIC_URL: "https://app.example.com", WHATSAPP_ALLOWED_SENDERS: sender,
};

it.each(["disconnect", "opt out"] as const)("rechecks messaging authority after reply-window lookup on %s", async (change) => {
  const { db } = await createTestPlatformDb();
  const outboxDb = db.kysely as unknown as Kysely<RabbitOutboxDatabase>;
  const outbox = createRabbitOutbox(outboxDb, payloadKeyFor(env, env.PLATFORM_JWT_SECRET)!);
  let releaseWindow!: () => void;
  const waitWindow = new Promise<void>((resolve) => { releaseWindow = resolve; });
  let windowRead = false;
  const executor = db.kysely.getExecutor();
  const executeQuery = executor.executeQuery.bind(executor);
  const observation = vi.spyOn(executor, "executeQuery").mockImplementation(async (query, queryId) => {
    const result = await executeQuery(query, queryId);
    if (query.sql.includes("max(expires_at) AS closes")) { windowRead = true; await waitWindow; }
    return result;
  });
  const runtime = createConfiguredWhatsAppRuntime({
    db, env, clerkAuth: createClerkAuth({ verifyToken: async () => ({ sub: owner }) }),
  });
  const request = vi.fn(async () => Response.json({ messages: [{ id: "wamid.test" }] }));
  vi.stubGlobal("fetch", request);
  try {
    const now = Date.now();
    await outbox.updatePreferences(owner, { voiceReplies: true, messageFirst: true, askBeforeActing: true,
      quietStart: "22:00", quietEnd: "22:00", timezone: "UTC", baseRevision: 0 });
    await sql`INSERT INTO whatsapp_connections (id, owner, sender, consent_version, created_at)
      VALUES ('d3f57742-611f-4fa9-ab15-2399d577518c', ${owner}, ${sender}, 'whatsapp-general-agent-v1', ${now - 1000})`.execute(db.kysely);
    await sql`INSERT INTO whatsapp_jobs (id, sender, state, available_at, expires_at, created_at, finished_at)
      VALUES ('wamid.window', ${sender}, 'complete', ${now}, ${now + 86_400_000}, ${now}, ${now})`.execute(db.kysely);
    expect(await outbox.enqueue(owner, { kind: "done", text: "Your task is ready.", dedupeKey: "delivery-test" })).toBe("queued");

    runtime.start();
    await vi.waitFor(() => expect(windowRead).toBe(true), { timeout: 12_000 });
    if (change === "disconnect") await sql`DELETE FROM whatsapp_connections WHERE owner = ${owner}`.execute(db.kysely);
    else await outboxDb.updateTable("messaging_rabbit_preferences").set({ message_first: false }).where("owner", "=", owner).execute();
    releaseWindow();

    await vi.waitFor(async () => {
      const state = await outboxDb.selectFrom("messaging_rabbit_outbox").select("state").where("owner", "=", owner).executeTakeFirstOrThrow();
      expect(state.state).not.toBe("sending");
    });
    expect(request).not.toHaveBeenCalled();
  } finally {
    releaseWindow();
    await runtime.shutdown();
    observation.mockRestore();
    vi.unstubAllGlobals();
    await destroyTestPlatformDb(db);
  }
}, 25_000);
