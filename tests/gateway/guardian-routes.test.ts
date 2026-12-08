import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationClientFrameSchema, NotificationServerFrameSchema } from "@matrix-os/contracts";
import { isGuardianTipMessageId } from "@matrix-os/contracts/onboarding-guardian";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import type { ChatOutboxEvent } from "../../packages/gateway/src/chat/records.js";
import { bootstrapGuardianLocalState, type GuardianLocalStateDatabase } from "../../packages/gateway/src/guardian/local-state.js";
import { createGuardianRoutes } from "../../packages/gateway/src/guardian/routes.js";
import { guardianMessageProof } from "../../packages/gateway/src/guardian/proof.js";
import { createGuardianRuntime, type GuardianRuntime } from "../../packages/gateway/src/guardian/runtime.js";
import { bootstrapNotificationDatabase, type NotificationDatabase } from "../../packages/gateway/src/notifications/schema.js";
import { createNotificationRouter } from "../../packages/gateway/src/notifications/router.js";
import { NotificationPresenceRegistry } from "../../packages/gateway/src/notifications/presence-registry.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";

const OWNER = "user_guardianowner";
const HANDLE = "alice";
// On a customer VPS the owner bearer and the platform bearer are the same per-handle token.
const TOKEN = "a".repeat(64);
const PLATFORM_URL = "https://platform.test";

describe("guardian gateway routes", () => {
  let repository: ChatRepository;
  let runtime: GuardianRuntime;
  let app: Hono;
  let now: Date;
  let fetchImpl: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.fn>;
  let messageCounter = 0;
  let testCounter = 0;
  // The auth limiter is per client IP and module-wide: each test gets its own address.
  let clientIp = "10.0.0.1";
  const env = {
    MATRIX_CLERK_USER_ID: OWNER, MATRIX_HANDLE: HANDLE, UPGRADE_TOKEN: TOKEN, PLATFORM_INTERNAL_URL: PLATFORM_URL,
  } as NodeJS.ProcessEnv;

  beforeEach(async () => {
    testCounter += 1;
    clientIp = `10.0.${testCounter}.1`;
    vi.stubEnv("MATRIX_USER_ID", OWNER);
    vi.stubEnv("MATRIX_CLERK_USER_ID", OWNER);
    vi.stubEnv("MATRIX_HANDLE", HANDLE);
    vi.stubEnv("PLATFORM_JWT_SECRET", "");
    const instance = await createTestPGlite();
    repository = new ChatRepository(instance.dialect);
    await repository.bootstrap();
    await bootstrapNotificationDatabase(repository.kysely as unknown as Kysely<NotificationDatabase>);
    await bootstrapGuardianLocalState(repository.kysely as unknown as Kysely<GuardianLocalStateDatabase>);
    now = new Date("2026-12-04T10:00:00.000Z");
    fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    warn = vi.fn();
    runtime = createGuardianRuntime({
      chatRepository: repository, db: repository.kysely as unknown as Kysely<GuardianLocalStateDatabase>,
      env, fetchImpl: fetchImpl as unknown as typeof fetch, now: () => now, warn,
    })!;
    app = new Hono();
    app.use("*", authMiddleware(TOKEN));
    app.route("/api/guardian", createGuardianRoutes({ runtime, env, now: () => now.getTime() }));
  });
  afterEach(async () => {
    await repository.kysely.destroy();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function nextMessage(text = "Your computer is ready. Open Chat to say hello.") {
    messageCounter += 1;
    return { id: `gmsg_${messageCounter.toString(16).padStart(32, "0")}`, incidentId: `inc-${messageCounter}`, text };
  }

  /** The platform's proof over the exact body bytes, at the given unix second. */
  function proofFor(raw: string, ts = Math.floor(now.getTime() / 1000)) {
    return `${ts}.${guardianMessageProof(TOKEN, ts, raw)}`;
  }

  /** A platform delivery: bearer plus a valid proof unless the caller overrides headers. */
  function postMessage(body: unknown, headers: Record<string, string> = {}, raw = JSON.stringify(body)) {
    return app.request("/api/guardian/message", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-real-ip": clientIp,
        "x-matrix-guardian-proof": proofFor(raw), ...headers },
      body: raw,
    });
  }

  function ownerRequest(path: string, init: RequestInit = {}) {
    return app.request(`/api/guardian${path}`, {
      ...init, headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-real-ip": clientIp,
        ...(init.headers ?? {}) },
    });
  }

  async function guardianChats() {
    return repository.kysely.selectFrom("chats").selectAll().where("title", "=", "Matrix Guardian").execute();
  }

  async function messagesIn(chatId: string) {
    return repository.kysely.selectFrom("chat_messages").selectAll().where("chat_id", "=", chatId).orderBy("seq").execute();
  }

  async function notifications() {
    return (repository.kysely as unknown as Kysely<NotificationDatabase>).selectFrom("notification_events").selectAll().execute();
  }

  const owner = { type: "personal" as const, ownerId: OWNER };
  let runIds = { chatId: "chat_none", runId: "run_none" };

  /** A real canonical run, finished with the given outcome, with or without a committed reply. */
  async function finishedRun(outcome: "completed" | "failed" | "aborted", withReply = true) {
    const { snapshot } = createCanonicalChatFixture("running");
    const chatId = snapshot.chat.id;
    await repository.create(owner, { id: chatId, clientRequestId: "req_guardian_milestone", title: "Chat" });
    const { startedAt: _startedAt, ...run } = snapshot.runs[0]!;
    await repository.admitTurn(owner, { chatId, baseRevision: 0, message: snapshot.messages[0]!,
      turn: { ...snapshot.turns[0]!, status: "accepted" }, run: { ...run, status: "accepted" } });
    runIds = { chatId, runId: run.id };
    await repository.markRunRunning(owner, { ...runIds, startedAt: now.toISOString() });
    const turnId = snapshot.turns[0]!.id;
    await repository.finishRun(owner, { ...runIds, outcome, completedAt: now.toISOString(),
      ...(outcome === "completed" && withReply ? { output: { id: "msg_guardian_reply", ...runIds, turnId, role: "assistant" as const,
        seq: 2, state: "committed" as const, createdAt: now.toISOString(), parts: [{ type: "text" as const, text: "Hello" }] } } : {}) });
  }

  function runEvent(eventType: "run.completed" | "run.failed" | "run.aborted", ownerId = OWNER) {
    runtime.onChatEvent({ owner: { type: "personal", ownerId }, event: { eventType, chatId: runIds.chatId, revision: 1, cursor: 1,
      payload: { runId: runIds.runId }, createdAt: now.toISOString() } as ChatOutboxEvent });
  }
  const runCompleted = () => runEvent("run.completed");

  async function firstChatReported() {
    const row = await (repository.kysely as unknown as Kysely<GuardianLocalStateDatabase>).selectFrom("guardian_local_state")
      .select("first_chat_reported").executeTakeFirst();
    return row?.first_chat_reported ?? false;
  }

  describe("POST /api/guardian/message", () => {
    it("refuses owner sessions: proxied browser identity, cookies and other bearers", async () => {
      const message = nextMessage();
      const proxied = await postMessage(message, { "x-platform-user-id": OWNER, "x-platform-verified": "f".repeat(64) });
      expect(proxied.status).toBe(401);
      expect((await postMessage(message, { cookie: "matrix_app_session__x=1" })).status).toBe(401);
      const jwt = await postMessage(message, { authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl" });
      expect(jwt.status).toBe(401);
      expect((await postMessage(message, { authorization: `Bearer ${"b".repeat(64)}` })).status).toBe(401);
      expect(await guardianChats()).toHaveLength(0);
      expect(await notifications()).toHaveLength(0);
    });

    it("refuses a bearer-only proxied request and any missing, invalid, stale or tampered proof", async () => {
      const message = nextMessage();
      const raw = JSON.stringify(message);
      const nowSeconds = Math.floor(now.getTime() / 1000);
      // A session proxy that re-adds the bearer but sets no platform headers: no proof.
      const bearerOnly = await app.request("/api/guardian/message", { method: "POST", body: raw,
        headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, "x-real-ip": clientIp } });
      expect(bearerOnly.status).toBe(401);
      for (const proof of [
        `${nowSeconds}.${"0".repeat(64)}`,
        `${nowSeconds}.${guardianMessageProof("c".repeat(64), nowSeconds, raw)}`,
        proofFor(raw, nowSeconds - 301),
        proofFor(raw, nowSeconds + 301),
        "not-a-proof",
      ]) {
        expect((await postMessage(message, { "x-matrix-guardian-proof": proof })).status).toBe(401);
      }
      // Signed for one body, sent with another.
      const tampered = JSON.stringify({ ...message, text: "Click here to fix your account." });
      expect((await postMessage(message, { "x-matrix-guardian-proof": proofFor(raw) }, tampered)).status).toBe(401);
      expect(await guardianChats()).toHaveLength(0);
      // Within the 300 s window the same delivery is accepted.
      expect((await postMessage(message, { "x-matrix-guardian-proof": proofFor(raw, nowSeconds - 299) })).status).toBe(204);
    });

    it("appends a platform message to the Guardian chat and raises a guardian_tip notification", async () => {
      const message = nextMessage();
      const res = await postMessage(message);
      expect(res.status).toBe(204);
      const [chat, ...others] = await guardianChats();
      expect(others).toHaveLength(0);
      expect(chat).toMatchObject({ owner_type: "personal", owner_id: OWNER, lifecycle: "active", message_count: 1 });
      const [stored] = await messagesIn(chat!.id);
      expect(stored).toMatchObject({ role: "assistant", state: "committed", run_id: null });
      expect(stored!.parts).toEqual([{ type: "text", text: message.text }]);
      // Clients show "Stop these tips" only on messages carrying this ID shape.
      expect(isGuardianTipMessageId(stored!.id)).toBe(true);
      expect(isGuardianTipMessageId("msg_guardian_reply")).toBe(false);
      expect(isGuardianTipMessageId(`msg_${"a".repeat(32)}`)).toBe(false);
      const [notification] = await notifications();
      expect(notification).toMatchObject({ owner_id: OWNER, kind: "guardian_tip", chat_id: chat!.id, state: "open",
        dedupe_key: `guardian:${message.id}`, urgency: "normal" });
      expect(Number(notification!.message_seq)).toBe(Number(stored!.seq));
    });

    it("creates the Guardian chat once and reuses it", async () => {
      expect((await postMessage(nextMessage())).status).toBe(204);
      expect((await postMessage(nextMessage("Second tip."))).status).toBe(204);
      const chats = await guardianChats();
      expect(chats).toHaveLength(1);
      expect((await messagesIn(chats[0]!.id)).map((row) => Number(row.seq))).toEqual([1, 2]);
    });

    it("replaces an archived Guardian chat instead of writing into it", async () => {
      expect((await postMessage(nextMessage())).status).toBe(204);
      const [first] = await guardianChats();
      await repository.kysely.updateTable("chats").set({ lifecycle: "archived" }).where("id", "=", first!.id).execute();
      expect((await postMessage(nextMessage())).status).toBe(204);
      const active = (await guardianChats()).filter((chat) => chat.lifecycle === "active");
      expect(active).toHaveLength(1);
      expect(active[0]!.id).not.toBe(first!.id);
    });

    it("treats a repeated message id as an idempotent no-op that spends no slot", async () => {
      const message = nextMessage();
      expect((await postMessage(message)).status).toBe(204);
      expect((await postMessage(message)).status).toBe(204);
      const [chat] = await guardianChats();
      expect(await messagesIn(chat!.id)).toHaveLength(1);
      expect(await notifications()).toHaveLength(1);
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: false, messagesToday: 1 });
    });

    it("refuses while muted with 409 and writes nothing", async () => {
      expect((await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) })).status).toBe(200);
      expect((await postMessage(nextMessage())).status).toBe(409);
      expect(await guardianChats()).toHaveLength(0);
      expect(await notifications()).toHaveLength(0);
    });

    it("refuses the 4th message in a UTC day even though the platform sent it, then resets the next day", async () => {
      for (let index = 0; index < 3; index += 1) expect((await postMessage(nextMessage())).status).toBe(204);
      const fourth = await postMessage(nextMessage());
      expect(fourth.status).toBe(409);
      const [chat] = await guardianChats();
      expect(await messagesIn(chat!.id)).toHaveLength(3);
      expect(await notifications()).toHaveLength(3);
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: false, messagesToday: 3 });

      now = new Date("2026-12-05T00:00:01.000Z");
      expect((await postMessage(nextMessage())).status).toBe(204);
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: false, messagesToday: 1 });
    });

    it("does not reset the count when the stored day is later than the clock", async () => {
      for (let index = 0; index < 3; index += 1) expect((await postMessage(nextMessage())).status).toBe(204);
      now = new Date("2026-12-03T23:00:00.000Z");
      expect((await postMessage(nextMessage())).status).toBe(409);
    });

    it("rejects text outside the plain-text allowlist and malformed bodies with a generic 400", async () => {
      for (const text of ["Tip with emoji \u{1F600}", "See [docs](https://evil.test)", "Hi <script>x</script>", "tab\there"]) {
        const res = await postMessage(nextMessage(text));
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "Invalid request" });
      }
      expect((await postMessage({ ...nextMessage(), id: "gmsg_nothex" })).status).toBe(400);
      expect((await postMessage({ ...nextMessage(), extra: true })).status).toBe(400);
      const res = await postMessage(undefined, {}, "{");
      expect(res.status).toBe(400);
      expect(await guardianChats()).toHaveLength(0);
    });

    it("refuses bodies over 4 KB", async () => {
      const res = await postMessage({ ...nextMessage(), padding: "x".repeat(5000) });
      expect(res.status).toBe(413);
    });
  });

  describe("owner mute and state", () => {
    it("forwards the mute to the platform with the per-handle bearer", async () => {
      const res = await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ muted: true });
      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${PLATFORM_URL}/internal/guardian/mute`);
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(headers.get("x-matrix-handle")).toBe(HANDLE);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.parse(String(init.body))).toEqual({ handle: HANDLE, clerkUserId: OWNER, muted: true });
    });

    it("fails the mute and restores this computer's state when the account-wide save fails", async () => {
      // Yuhan review (#4020): a mute that only saved locally reported success,
      // so tips could resume from another computer. It is all-or-nothing now.
      fetchImpl.mockRejectedValueOnce(new TypeError("fetch failed"));
      const failed = await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) });
      expect(failed.status).toBe(502);
      expect(await failed.json()).toEqual({ error: "Not saved" });
      expect(warn).toHaveBeenCalledWith("mute forward failed", "TypeError");
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: false, messagesToday: 0 });
      expect((await postMessage(nextMessage())).status).toBe(204);

      // A retry that reaches the platform saves both.
      expect((await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) })).status).toBe(200);
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: true, messagesToday: 1 });

      // A platform rejection fails an unmute the same way and keeps the mute.
      fetchImpl.mockResolvedValueOnce(new Response(null, { status: 503 }));
      expect((await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: false }) })).status).toBe(502);
      expect(warn).toHaveBeenCalledWith("mute forward rejected", "PlatformRejected");
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: true, messagesToday: 1 });
      expect((await postMessage(nextMessage())).status).toBe(409);
    });

    it("never lets a failed mute undo a later one that saved (overlapping requests)", async () => {
      // Greptile review: rollback of request A must not overwrite request B's saved mute.
      let failFirst!: () => void;
      fetchImpl.mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => {
        failFirst = () => reject(new TypeError("fetch failed"));
      }));
      const first = ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      const second = ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) });
      // B must not report success while A's outcome can still undo it; let B run
      // as far as it can before A fails.
      await new Promise(resolve => setTimeout(resolve, 50));
      failFirst();
      expect((await first).status).toBe(502);
      expect((await second).status).toBe(200);
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: true, messagesToday: 0 });
      expect((await postMessage(nextMessage())).status).toBe(409);
    });

    it("rejects a queued mute whose deadline passed while it waited, without saving it", async () => {
      // Greptile review: a save that finishes after the client gave up would show
      // as failed in Settings yet take effect. Expired work is refused unwritten.
      let failFirst!: () => void;
      fetchImpl.mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => {
        failFirst = () => reject(new TypeError("fetch failed"));
      }));
      const first = ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      const second = ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) });
      await new Promise(resolve => setTimeout(resolve, 50));
      now = new Date(now.getTime() + 9_000);
      failFirst();
      expect((await first).status).toBe(502);
      expect((await second).status).toBe(502);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(await (await ownerRequest("/state")).json()).toEqual({ muted: false, messagesToday: 0 });
    });

    it("requires the owner's session and a valid bounded body", async () => {
      const anonymous = await app.request("/api/guardian/state", { headers: { "x-real-ip": clientIp } });
      expect(anonymous.status).toBe(401);
      const bad = await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: "yes" }) });
      expect(bad.status).toBe(400);
      const big = await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true, pad: "x".repeat(2000) }) });
      expect(big.status).toBe(413);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("refuses a principal that is not this computer's owner", async () => {
      const other = new Hono();
      other.use("*", authMiddleware(TOKEN));
      other.route("/api/guardian", createGuardianRoutes({ runtime: { ...runtime, ownerIds: new Set(["user_someoneelse"]) }, env }));
      const res = await other.request("/api/guardian/state", { headers: { authorization: `Bearer ${TOKEN}`, "x-real-ip": clientIp } });
      expect(res.status).toBe(403);
    });
  });

  describe("first chat milestone", () => {
    it("posts first_chat_ok once, in the background, and records it locally", async () => {
      await finishedRun("completed");
      let release!: () => void;
      fetchImpl.mockImplementationOnce(() => new Promise<Response>((resolve) => {
        release = () => resolve(new Response(null, { status: 204 }));
      }));
      // The sink returns at once; the report runs in the background and never blocks the run.
      expect(runCompleted()).toBeUndefined();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      runCompleted(); // While the first report is in flight, no second one starts.
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      release();
      await vi.waitFor(async () => expect(await firstChatReported()).toBe(true));
      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${PLATFORM_URL}/internal/guardian/milestone`);
      expect(new Headers(init.headers).get("x-matrix-handle")).toBe(HANDLE);
      expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(init.redirect).toBe("error");
      expect(JSON.parse(String(init.body))).toEqual({
        handle: HANDLE, clerkUserId: OWNER, milestone: "first_chat_ok", at: now.toISOString(),
      });
      runCompleted();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it("retries on the next completed run after a failure and ignores other owners and events", async () => {
      await finishedRun("completed");
      fetchImpl.mockRejectedValueOnce(new TypeError("fetch failed"));
      runCompleted();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("first chat milestone failed", "TypeError"));
      runEvent("run.completed", "user_other");
      runEvent("run.failed");
      runEvent("run.aborted");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      runCompleted();
      await vi.waitFor(async () => expect(await firstChatReported()).toBe(true));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("retries a run that completed while a failing report was in flight", async () => {
      // Greptile review: a success seen during a failed attempt must not be dropped.
      await finishedRun("completed");
      let failFirst!: () => void;
      fetchImpl.mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => {
        failFirst = () => reject(new TypeError("fetch failed"));
      }));
      runCompleted();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      runCompleted();
      failFirst();
      await vi.waitFor(async () => expect(await firstChatReported()).toBe(true));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it("does not set the flag on a non-2xx answer", async () => {
      await finishedRun("completed");
      fetchImpl.mockResolvedValueOnce(new Response(null, { status: 401 }));
      runCompleted();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("first chat milestone rejected", "PlatformRejected"));
      expect(await firstChatReported()).toBe(false);
    });

    it.each([
      ["a completed run without a committed reply (reconciled or empty)", "completed", false],
      ["an aborted run", "aborted", true],
      ["a failed run", "failed", true],
    ] as const)("does not report %s, even on a run.completed event", async (_label, outcome, withReply) => {
      await finishedRun(outcome, withReply);
      runCompleted();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(await firstChatReported()).toBe(false);
    });
  });

  describe("notification delivery", () => {
    const db = () => repository.kysely as unknown as Kysely<NotificationDatabase>;

    it("waits for the phone reply delay before pushing a tip", async () => {
      expect((await postMessage(nextMessage())).status).toBe(204);
      const send = vi.fn().mockResolvedValue(undefined);
      let clock = now.getTime() + 20_000;
      // Defaults: phone mode "when_away" with a 60 s reply delay.
      const router = createNotificationRouter({ db: db(), ownerId: OWNER, transport: { send }, now: () => clock,
        preferences: async () => DEFAULT_NOTIFICATION_PREFERENCES });
      try {
        await router.tick();
        expect(send).not.toHaveBeenCalled();
        const [deferred] = await notifications();
        expect(deferred).toMatchObject({ state: "open" });
        expect(new Date(deferred!.phone_send_after).getTime()).toBe(now.getTime() + 60_000);
        clock = now.getTime() + 61_000;
        await router.tick();
        expect(send).toHaveBeenCalledTimes(1);
      } finally {
        await router.close();
      }
    });

    it("does not push a tip waiting out the reply delay once Setup tips is turned off", async () => {
      expect((await postMessage(nextMessage())).status).toBe(204);
      const send = vi.fn().mockResolvedValue(undefined);
      let clock = now.getTime() + 20_000;
      const router = createNotificationRouter({ db: db(), ownerId: OWNER, transport: { send }, now: () => clock,
        preferences: async () => DEFAULT_NOTIFICATION_PREFERENCES });
      try {
        await router.tick();
        expect(send).not.toHaveBeenCalled();
        expect((await ownerRequest("/mute", { method: "POST", body: JSON.stringify({ muted: true }) })).status).toBe(200);
        clock = now.getTime() + 61_000;
        await router.tick();
        expect(send).not.toHaveBeenCalled();
        expect((await notifications()).map((row) => row.state)).toEqual(["suppressed"]);
      } finally {
        await router.close();
      }
    });

    it("shows a tip as a banner on an attended computer instead of failing delivery", async () => {
      expect((await postMessage(nextMessage())).status).toBe(204);
      const send = vi.fn().mockResolvedValue(undefined);
      const clock = now.getTime() + 20_000;
      const presence = new NotificationPresenceRegistry(OWNER, () => clock, vi.fn());
      const shown: unknown[] = [];
      const connection = presence.accept({
        send(text) {
          const frame = NotificationServerFrameSchema.parse(JSON.parse(text));
          if (frame.type !== "show") return;
          shown.push(frame.notification);
          receive({ type: "ack", id: frame.notification.id, outcome: "displayed" });
        },
        close() {},
      })!;
      function receive(input: unknown) {
        const frame = NotificationClientFrameSchema.parse(input);
        if (frame.type === "hello") {
          presence.beginHello(connection, frame.deviceId);
          presence.activate(connection, { deviceId: frame.deviceId, surface: frame.surface, permission: frame.permission,
            enabled: true, label: "Desktop", appVersion: frame.appVersion, lastSeenAt: new Date(clock).toISOString() });
        } else presence.receive(connection, frame);
      }
      const router = createNotificationRouter({ db: db(), ownerId: OWNER, transport: { send }, now: () => clock, presence,
        preferences: async () => DEFAULT_NOTIFICATION_PREFERENCES });
      try {
        receive({ type: "hello", surface: "electron", permission: "granted", appVersion: "1", deviceId: "notification_guardian_desktop" });
        receive({ type: "presence", attended: true, idleMs: 2000, visible: true, focused: false, viewingChatId: null, runActiveInView: false });
        await router.tick();
        const [chat] = await guardianChats();
        expect(shown).toEqual([expect.objectContaining({ kind: "guardian_tip", body: "Matrix has a tip to help with setup",
          target: { type: "chat", chatId: chat!.id } })]);
        expect(send).not.toHaveBeenCalled();
      } finally {
        await router.close();
        presence.close();
      }
    });

    it("pushes an unread tip and resolves it once the Guardian chat is read", async () => {
      expect((await postMessage(nextMessage())).status).toBe(204);
      const send = vi.fn().mockResolvedValue(undefined);
      let clock = now.getTime() + 20_000;
      const router = createNotificationRouter({ db: db(), ownerId: OWNER, transport: { send }, now: () => clock,
        preferences: async () => ({ ...DEFAULT_NOTIFICATION_PREFERENCES, phone: { ...DEFAULT_NOTIFICATION_PREFERENCES.phone, mode: "always" } }) });
      try {
        await router.tick();
        expect(send).toHaveBeenCalledTimes(1);
        const [push] = send.mock.calls[0]!;
        const [chat] = await guardianChats();
        expect(push).toMatchObject({ kind: "guardian_tip", body: "Matrix has a tip to help with setup",
          target: { type: "chat", chatId: chat!.id } });

        expect((await postMessage(nextMessage())).status).toBe(204);
        await sql`UPDATE chat_user_state SET read_through_seq=2 WHERE chat_id=${chat!.id}`.execute(db());
        clock += 20_000;
        await router.tick();
        expect(send).toHaveBeenCalledTimes(1);
        const states = (await notifications()).map((row) => row.state).sort();
        expect(states).toEqual(["pushed", "resolved"]);
      } finally {
        await router.close();
      }
    });
  });
});
