// Outcome (WS-5, ENG-761): Studio's "snooze until the agent replies" wakes a chat only when the agent replies. The
// navigation list carries `lastReplyAt`: the time of the agent's last turn outcome (a turn end, a question or approval
// request, a limit stop or an error), computed server-side from durable run state in the one list statement.
// Faults detected: a read, a user message or a running heartbeat moving the reply time (which would wake a snoozed chat
// on the owner's own activity); an older outcome hiding a newer one; a per-chat round trip; and the field reaching a
// released client whose strict navigation schema would reject the whole snapshot.
import { afterEach, describe, expect, it } from "vitest";
import { sql, type KyselyPlugin } from "kysely";
import { CanonicalChatNavigationResponseSchema, CanonicalChatNavigationPageResponseSchema } from "@matrix-os/contracts";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { createChatNavigationRepository } from "../../packages/gateway/src/chat/navigation-repository.js";
import { createCanonicalChatService } from "../../packages/gateway/src/chat/service.js";
import { createCanonicalChatRoutes } from "../../packages/gateway/src/chat/routes.js";
import { createCollaborationTestDatabase, createRealCollaborationTestDatabase, type CollaborationTestDatabase } from "./collaboration-test-support.js";

const owner = { type: "personal" as const, ownerId: "reply_owner" };
const CHAT = "chat_reply_owner_1";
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
    VALUES (${CHAT},'personal',${owner.ownerId},'req_reply','Reply','active','none','2026-12-10T08:00:00Z'::timestamptz)`.execute(db);
  return { db, navigation, service, count, repository };
}

type Db = NonNullable<typeof fixture>["db"];
let runs = 0;
/** One turn and run of the chat, with its terminal time when it ended. */
async function run(db: Db, input: { status: string; createdAt: string; completedAt?: string; updatedAt?: string }) {
  runs += 1;
  const id = `run_reply_${runs}`;
  const message = `msg_reply_${runs}`;
  const turn = `cturn_reply_${runs}`;
  const outcome = ["completed", "failed", "aborted"].includes(input.status) ? input.status : null;
  await sql`INSERT INTO chat_messages (id,chat_id,seq,role,state,turn_id,parts,byte_count,created_at)
    VALUES (${message},${CHAT},${runs * 10},'user','committed',${turn},'[]'::jsonb,0,${input.createdAt}::timestamptz)`.execute(db);
  await sql`INSERT INTO chat_turns (id,chat_id,client_request_id,base_message_seq,input_message_id,status,created_at,updated_at)
    VALUES (${turn},${CHAT},${`req_${turn}`},0,${message},'accepted',${input.createdAt}::timestamptz,${input.createdAt}::timestamptz)`.execute(db);
  await sql`INSERT INTO chat_runs (id,chat_id,turn_id,client_request_id,attempt,driver_kind,instance_id,selection,interaction_mode,
      permission_mode,status,outcome,started_at,completed_at,history_boundary_seq,capability_snapshot,created_at,updated_at)
    VALUES (${id},${CHAT},${turn},${`req_${id}`},1,'codex','codex_default','{}'::jsonb,'default','supervised',${input.status},${outcome},
      ${input.createdAt}::timestamptz,${input.completedAt ?? null}::timestamptz,0,'{}'::jsonb,${input.createdAt}::timestamptz,
      ${input.updatedAt ?? input.completedAt ?? input.createdAt}::timestamptz)`.execute(db);
  return id;
}
let events = 0;
async function event(db: Db, runId: string, type: string, occurredAt: string) {
  events += 1;
  await sql`INSERT INTO chat_run_events (id,chat_id,run_id,run_seq,event,occurred_at)
    VALUES (${`act_reply_${events}`},${CHAT},${runId},${events},${JSON.stringify({ type })}::jsonb,${occurredAt}::timestamptz)`.execute(db);
}
async function lastReplyAt(navigation: ReturnType<typeof createChatNavigationRepository>) {
  const snapshot = CanonicalChatNavigationResponseSchema.parse(await navigation.list(owner, { version: 1, limit: 1000 }));
  return snapshot.items.find(item => item.chat.id === CHAT)?.lastReplyAt;
}

for (const [label, real] of [["PostgreSQL-compatible", false], ["real PostgreSQL", true]] as const) {
  const suite = real && !process.env.MATRIX_TEST_POSTGRES_URL ? describe.skip : describe;
  suite(`${label} navigation lastReplyAt`, () => {
    it("is null before the agent has replied, and while its first turn is still working", async () => {
      const { db, navigation } = await setup(real);
      expect(await lastReplyAt(navigation)).toBeNull();
      const working = await run(db, { status: "running", createdAt: "2026-12-10T09:00:00.000Z" });
      await event(db, working, "agent.activity", "2026-12-10T09:00:05.000Z");
      expect(await lastReplyAt(navigation)).toBeNull();
    });

    it("is a completed turn's end, and a failed turn's end (limit stop or error)", async () => {
      const { db, navigation } = await setup(real);
      await run(db, { status: "completed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:01:00.000Z");
      await run(db, { status: "failed", createdAt: "2026-12-10T09:05:00.000Z", completedAt: "2026-12-10T09:06:00.000Z" });
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:06:00.000Z");
    });

    it("is when the working turn asked for approval or input, and keeps that question after it is answered", async () => {
      const { db, navigation } = await setup(real);
      await run(db, { status: "completed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      const waiting = await run(db, { status: "waiting_for_approval", createdAt: "2026-12-10T09:10:00.000Z", updatedAt: "2026-12-10T09:10:30.000Z" });
      await event(db, waiting, "approval.requested", "2026-12-10T09:10:30.000Z");
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:10:30.000Z");
      await event(db, waiting, "approval.resolved", "2026-12-10T09:12:00.000Z");
      await event(db, waiting, "input.requested", "2026-12-10T09:13:00.000Z");
      await sql`UPDATE chat_runs SET status='waiting_for_input', updated_at='2026-12-10T09:13:00Z' WHERE id=${waiting}`.execute(db);
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:13:00.000Z");
      await event(db, waiting, "input.resolved", "2026-12-10T09:14:00.000Z");
      await sql`UPDATE chat_runs SET status='running', updated_at='2026-12-10T09:14:00Z' WHERE id=${waiting}`.execute(db);
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:13:00.000Z");
    });

    it("the newest outcome wins over an older one, whatever order the runs were made in", async () => {
      const { db, navigation } = await setup(real);
      await run(db, { status: "completed", createdAt: "2026-12-10T09:20:00.000Z", completedAt: "2026-12-10T09:30:00.000Z" });
      await run(db, { status: "failed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:05:00.000Z" });
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:30:00.000Z");
    });

    it("does not move on a read, a user message, the owner stopping a turn, or a running heartbeat", async () => {
      const { db, navigation } = await setup(real);
      await run(db, { status: "completed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
      const reply = "2026-12-10T09:01:00.000Z";
      // A read.
      await sql`INSERT INTO chat_user_state(chat_id,principal_id,pinned,muted,read_through_seq,marked_unread)
        VALUES (${CHAT},${owner.ownerId},false,false,99,false)`.execute(db);
      await sql`UPDATE chats SET updated_at='2026-12-10T10:00:00Z' WHERE id=${CHAT}`.execute(db);
      expect(await lastReplyAt(navigation)).toBe(reply);
      // A user message the owner stopped, then a new turn whose run only reports progress.
      await run(db, { status: "aborted", createdAt: "2026-12-10T10:05:00.000Z", completedAt: "2026-12-10T10:06:00.000Z" });
      const working = await run(db, { status: "running", createdAt: "2026-12-10T10:10:00.000Z" });
      await sql`UPDATE chats SET activity_at='2026-12-10T10:10:00Z', updated_at='2026-12-10T10:10:00Z' WHERE id=${CHAT}`.execute(db);
      await event(db, working, "agent.activity", "2026-12-10T10:11:00.000Z");
      await event(db, working, "assistant.delta", "2026-12-10T10:12:00.000Z");
      await sql`UPDATE chat_runs SET updated_at='2026-12-10T10:13:00Z' WHERE id=${working}`.execute(db);
      expect(await lastReplyAt(navigation)).toBe(reply);
    });

    it("stays one owner-scoped statement, whatever runs and events the chats hold", async () => {
      const { db, navigation, count } = await setup(real);
      const waiting = await run(db, { status: "waiting_for_input", createdAt: "2026-12-10T09:00:00.000Z" });
      await event(db, waiting, "input.requested", "2026-12-10T09:00:10.000Z");
      count.value = 0;
      expect(await lastReplyAt(navigation)).toBe("2026-12-10T09:00:10.000Z");
      expect(count.value).toBe(1);
    });
  });
}

describe("navigation routes offer lastReplyAt only to clients that ask", () => {
  it("omits it for released strict clients, includes it with X-Matrix-Chat-Last-Reply: 1, and rejects other values", async () => {
    const { db, service } = await setup();
    await run(db, { status: "completed", createdAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:00.000Z" });
    const app = createCanonicalChatRoutes({ service, getPrincipal: () => ({ userId: owner.ownerId, source: "jwt" }) });
    const released = CanonicalChatNavigationResponseSchema.parse(await (await app.request("/api/chat-navigation")).json());
    expect(released.items[0]).not.toHaveProperty("lastReplyAt");
    const asked = await app.request("/api/chat-navigation", { headers: { "X-Matrix-Chat-Last-Reply": "1" } });
    expect(CanonicalChatNavigationResponseSchema.parse(await asked.json()).items[0]?.lastReplyAt).toBe("2026-12-10T09:01:00.000Z");
    expect((await app.request("/api/chat-navigation", { headers: { "X-Matrix-Chat-Last-Reply": "2" } })).status).toBe(400);
    const page = CanonicalChatNavigationPageResponseSchema.parse(await (await app.request("/api/chat-navigation/page?group=done")).json());
    expect(page.items[0]).not.toHaveProperty("lastReplyAt");
    const askedPage = await app.request("/api/chat-navigation/page?group=done", { headers: { "X-Matrix-Chat-Last-Reply": "1" } });
    expect(CanonicalChatNavigationPageResponseSchema.parse(await askedPage.json()).items[0]?.lastReplyAt).toBe("2026-12-10T09:01:00.000Z");
  });
});
