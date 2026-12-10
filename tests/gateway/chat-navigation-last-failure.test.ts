// Outcome (WS-5, ENG-761): the Inbox shows a failed chat's reason as a red subline. The navigation list carries
// `lastFailure: { code, summary }` when the chat's latest run failed, with the summary taken only from reviewed app copy
// keyed by the run's bounded error code (the Chat failure notice's own mapper), computed in the one list statement.
// Faults detected: provider or raw error text from the run row reaching the client; a failure that outlives a later
// successful, aborted or working run; an owner stop shown as a failure; a per-chat round trip; and the field reaching a
// released client whose strict navigation schema would reject the whole snapshot.
import { afterEach, describe, expect, it } from "vitest";
import { sql, type KyselyPlugin } from "kysely";
import { CanonicalChatNavigationResponseSchema, CanonicalChatNavigationPageResponseSchema } from "@matrix-os/contracts";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createChatNavigationRepository } from "../../packages/gateway/src/chat/navigation-repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";

const owner = { type: "personal" as const, ownerId: "failure_owner" };
const CHAT = "chat_failure_owner_1";
const GENERIC = "The agent could not finish. Try again.";
let fixture: CollaborationTestDatabase | undefined;
afterEach(async () => { await fixture?.destroy(); fixture = undefined; });

async function setup(real = false) {
  fixture = await (real ? createRealCollaborationTestDatabase() : createCollaborationTestDatabase());
  const repository = new ChatRepository(fixture.db);
  await repository.bootstrap();
  await sql`CREATE TABLE bot_chat_bindings (owner_id TEXT NOT NULL, bot_id TEXT NOT NULL, chat_id TEXT NOT NULL,
    kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), removed_at TIMESTAMPTZ)`.execute(fixture.db);
  const count = { value: 0 };
  const plugin: KyselyPlugin = { transformQuery(args) { count.value += 1; return args.node; }, async transformResult(args) { return args.result; } };
  const navigation = createChatNavigationRepository(fixture.db.withPlugin(plugin));
  const service = createCanonicalChatService(repository, { navigation });
  const db = fixture.db;
  await sql`INSERT INTO chats (id,owner_type,owner_id,create_request_id,title,lifecycle,attention,activity_at)
    VALUES (${CHAT},'personal',${owner.ownerId},'req_failure','Failure','active','none','2026-12-10T08:00:00Z'::timestamptz)`.execute(db);
  return { db, navigation, service, count };
}

type Db = NonNullable<typeof fixture>["db"];
let runs = 0;
/** One turn and run of the chat, with its terminal time when it ended. */
async function run(db: Db, input: { status: string; createdAt: string; completedAt?: string }) {
  runs += 1;
  const id = `run_failure_${runs}`;
  const message = `msg_failure_${runs}`;
  const turn = `cturn_failure_${runs}`;
  const outcome = ["completed", "failed", "aborted"].includes(input.status) ? input.status : null;
  await sql`INSERT INTO chat_messages (id,chat_id,seq,role,state,turn_id,parts,byte_count,created_at)
    VALUES (${message},${CHAT},${runs * 10},'user','committed',${turn},'[]'::jsonb,0,${input.createdAt}::timestamptz)`.execute(db);
  await sql`INSERT INTO chat_turns (id,chat_id,client_request_id,base_message_seq,input_message_id,status,created_at,updated_at)
    VALUES (${turn},${CHAT},${`req_${turn}`},0,${message},'accepted',${input.createdAt}::timestamptz,${input.createdAt}::timestamptz)`.execute(db);
  await sql`INSERT INTO chat_runs (id,chat_id,turn_id,client_request_id,attempt,driver_kind,instance_id,selection,interaction_mode,
      permission_mode,status,outcome,started_at,completed_at,history_boundary_seq,capability_snapshot,created_at,updated_at)
    VALUES (${id},${CHAT},${turn},${`req_${id}`},1,'codex','codex_default','{}'::jsonb,'default','supervised',${input.status},${outcome},
      ${input.createdAt}::timestamptz,${input.completedAt ?? null}::timestamptz,0,'{}'::jsonb,${input.createdAt}::timestamptz,
      ${input.completedAt ?? input.createdAt}::timestamptz)`.execute(db);
  return id;
}
let events = 0;
/** The run's `run.error` activity as the orchestrator persists it. */
async function runError(db: Db, runId: string, error: { code: string; safeMessage: string }, occurredAt: string) {
  events += 1;
  const activity = { id: `act_failure_${events}`, chatId: CHAT, runId, sequence: events, occurredAt, type: "run.error",
    error: { ...error, retryable: false } };
  await sql`INSERT INTO chat_run_events (id,chat_id,run_id,run_seq,event,occurred_at)
    VALUES (${activity.id},${CHAT},${runId},${events},${JSON.stringify(activity)}::jsonb,${occurredAt}::timestamptz)`.execute(db);
}
async function snapshot(navigation: ReturnType<typeof createChatNavigationRepository>) {
  return CanonicalChatNavigationResponseSchema.parse(await navigation.list(owner, { version: 1, limit: 1000 }));
}
async function lastFailure(navigation: ReturnType<typeof createChatNavigationRepository>) {
  return (await snapshot(navigation)).items.find(item => item.chat.id === CHAT)?.lastFailure;
}

for (const [label, real] of [["PostgreSQL-compatible", false], ["real PostgreSQL", true]] as const) {
  const suite = real && !process.env.MATRIX_TEST_POSTGRES_URL ? describe.skip : describe;
  suite(`${label} navigation lastFailure`, () => {
    it("is null before any run and after a completed one", async () => {
      const { db, navigation } = await setup(real);
      expect(await lastFailure(navigation)).toBeNull();
      await run(db, { status: "completed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      expect(await lastFailure(navigation)).toBeNull();
    });

    it("maps the latest failed run's error to the Chat notice's reviewed copy", async () => {
      const { db, navigation } = await setup(real);
      const limited = await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      await runError(db, limited, { code: "run_failed", safeMessage: "Usage limit reached. Wait for reset or switch connection." }, "2026-12-10T09:01:00.000Z");
      expect(await lastFailure(navigation)).toEqual({ code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." });
      const signedOut = await run(db, { status: "failed", createdAt: "2026-12-10T09:05:00.000Z", completedAt: "2026-12-10T09:06:00.000Z" });
      await runError(db, signedOut, { code: "provider_unavailable", safeMessage: "Sign-in required. Reconnect in Agents & providers on this computer." }, "2026-12-10T09:06:00.000Z");
      expect(await lastFailure(navigation)).toEqual({ code: "provider_unavailable", summary: "Sign-in required. Reconnect in Agents & providers on this computer." });
      const timedOut = await run(db, { status: "failed", createdAt: "2026-12-10T09:10:00.000Z", completedAt: "2026-12-10T09:11:00.000Z" });
      await runError(db, timedOut, { code: "run_failed", safeMessage: "The agent timed out. Check progress before trying again." }, "2026-12-10T09:11:00.000Z");
      expect(await lastFailure(navigation)).toEqual({ code: "run_failed", summary: "The agent timed out. Check progress before trying again." });
    });

    it("never passes the run row's provider or raw error text through; unknown codes and missing errors are generic", async () => {
      const { db, navigation } = await setup(real);
      const raw = await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      await runError(db, raw, { code: "service_unavailable", safeMessage: "Anthropic API 529 overloaded_error for claude-opus at /home/matrix/home/.claude" }, "2026-12-10T09:01:00.000Z");
      const first = await snapshot(navigation);
      expect(first.items[0]?.lastFailure).toEqual({ code: "service_unavailable", summary: "Chat service is temporarily unavailable. Try again." });
      expect(JSON.stringify(first)).not.toMatch(/Anthropic|529|overloaded|claude-opus|\/home\/matrix/);
      const unknown = await run(db, { status: "failed", createdAt: "2026-12-10T09:05:00.000Z", completedAt: "2026-12-10T09:06:00.000Z" });
      await runError(db, unknown, { code: "openai_quota_exceeded", safeMessage: "OpenAI says: quota exceeded for org-123" }, "2026-12-10T09:06:00.000Z");
      const second = await snapshot(navigation);
      expect(second.items[0]?.lastFailure).toEqual({ code: "run_failed", summary: GENERIC });
      expect(JSON.stringify(second)).not.toMatch(/OpenAI|quota|org-123/);
      await run(db, { status: "failed", createdAt: "2026-12-10T09:10:00.000Z", completedAt: "2026-12-10T09:11:00.000Z" });
      expect(await lastFailure(navigation)).toEqual({ code: "run_failed", summary: GENERIC });
    });

    it("uses the run's latest error when it has several", async () => {
      const { db, navigation } = await setup(real);
      const failed = await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:02:00.000Z" });
      await runError(db, failed, { code: "service_unavailable", safeMessage: "Connection lost. Reconnect or try again." }, "2026-12-10T09:01:00.000Z");
      await runError(db, failed, { code: "run_failed", safeMessage: "Usage limit reached. Wait for reset or switch connection." }, "2026-12-10T09:02:00.000Z");
      expect(await lastFailure(navigation)).toEqual({ code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." });
    });

    it("clears when a later run completes, is stopped by the owner, or is working", async () => {
      const { db, navigation } = await setup(real);
      const failed = await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      await runError(db, failed, { code: "run_failed", safeMessage: "Usage limit reached. Wait for reset or switch connection." }, "2026-12-10T09:01:00.000Z");
      expect(await lastFailure(navigation)).toMatchObject({ code: "run_failed" });
      const working = await run(db, { status: "running", createdAt: "2026-12-10T09:05:00.000Z" });
      expect(await lastFailure(navigation)).toBeNull();
      await sql`UPDATE chat_runs SET status='aborted', outcome='aborted', completed_at='2026-12-10T09:06:00Z' WHERE id=${working}`.execute(db);
      expect(await lastFailure(navigation)).toBeNull();
      await run(db, { status: "completed", createdAt: "2026-12-10T09:10:00.000Z", completedAt: "2026-12-10T09:11:00.000Z" });
      expect(await lastFailure(navigation)).toBeNull();
    });

    it("stays one owner-scoped statement", async () => {
      const { db, navigation, count } = await setup(real);
      const failed = await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      await runError(db, failed, { code: "run_failed", safeMessage: "Usage limit reached. Wait for reset or switch connection." }, "2026-12-10T09:01:00.000Z");
      count.value = 0;
      expect(await lastFailure(navigation)).toMatchObject({ code: "run_failed" });
      expect(count.value).toBe(1);
    });
  });
}

describe("navigation routes offer lastFailure only to clients that ask", () => {
  it("omits it for released strict clients, includes it with X-Matrix-Chat-Failure: 1, and rejects other values", async () => {
    const { db, service } = await setup();
    const failed = await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
    await runError(db, failed, { code: "run_failed", safeMessage: "Usage limit reached. Wait for reset or switch connection." }, "2026-12-10T09:01:00.000Z");
    const expected = { code: "run_failed", summary: "Usage limit reached. Wait for reset or switch connection." };
    const app = createCanonicalChatRoutes({ service, getPrincipal: () => ({ userId: owner.ownerId, source: "jwt" }) });
    const released = CanonicalChatNavigationResponseSchema.parse(await (await app.request("/api/chat-navigation")).json());
    expect(released.items[0]).not.toHaveProperty("lastFailure");
    // The reply-time opt-in alone does not opt into failures: clients built for it parse lastFailure strictly.
    const replyOnly = await app.request("/api/chat-navigation", { headers: { "X-Matrix-Chat-Last-Reply": "1" } });
    expect(CanonicalChatNavigationResponseSchema.parse(await replyOnly.json()).items[0]).not.toHaveProperty("lastFailure");
    const asked = await app.request("/api/chat-navigation", { headers: { "X-Matrix-Chat-Failure": "1" } });
    expect(CanonicalChatNavigationResponseSchema.parse(await asked.json()).items[0]?.lastFailure).toEqual(expected);
    expect((await app.request("/api/chat-navigation", { headers: { "X-Matrix-Chat-Failure": "2" } })).status).toBe(400);
    const page = CanonicalChatNavigationPageResponseSchema.parse(await (await app.request("/api/chat-navigation/page?group=done")).json());
    expect(page.items[0]).not.toHaveProperty("lastFailure");
    const askedPage = await app.request("/api/chat-navigation/page?group=done", { headers: { "X-Matrix-Chat-Failure": "1" } });
    const pageItem = CanonicalChatNavigationPageResponseSchema.parse(await askedPage.json()).items[0];
    expect(pageItem?.lastFailure).toEqual(expected);
  });
});
