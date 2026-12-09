import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { randomBytes, randomUUID } from "node:crypto";
import { defaultInterviewDraft, INTERVIEW_LIMITS, InterviewSchema, InvitationBatchResultSchema, InvitationListSchema, RemindResultSchema } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { InterviewService } from "../../../packages/gateway/src/discovery/interview-service.js";
import { createTestDb, headerActor, programmeBody, req, staticGate } from "./helpers.js";

const ready = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Map every step from invoice received to paid"], topics: [{ id: "receiving", title: "Receiving invoices", required: true, questions: [] }] };
const person = (i: number) => ({ kind: "external" as const, email: `person${i}@acme.example`, displayName: `Person ${i}`, roleLabel: "AP clerk", teamLabel: "Finance" });

describe("/api/discovery interviews and invitations", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let clock: Date;
  let sent: Array<{ to: string; reminder: boolean }>;
  let inbox: Array<{ actorId: string; reminder: boolean }>;
  let pid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    clock = new Date("2026-12-08T09:00:00.000Z");
    sent = [];
    inbox = [];
    runtime = await startDiscovery({
      kysely: handle.db, ownerId: "owner_1", hostLabel: "this computer", gate: staticGate("all"), resolveActor: headerActor,
      hostKey: hostKeyFromBytes(randomBytes(32)), now: () => clock,
      mailer: { sendInvite: async ({ to, reminder }) => { sent.push({ to, reminder }); } },
      inbox: { push: async ({ actorId, reminder }) => { inbox.push({ actorId, reminder }); } },
    });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await (await app.request(req("/api/discovery/programmes", { method: "POST", body: programmeBody }))).json()).programme.id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  const base = () => `/api/discovery/programmes/${pid}/interviews`;
  async function published() {
    const created = InterviewSchema.parse(await (await app.request(req(base(), { method: "POST", body: { draft: ready } }))).json());
    const res = await app.request(req(`${base()}/${created.id}/publish`, { method: "POST", body: { baseRevision: created.revision } }));
    return InterviewSchema.parse(await res.json());
  }

  it("saves an incomplete draft but refuses to publish it", async () => {
    const res = await app.request(req(base(), { method: "POST", body: { draft: defaultInterviewDraft(["Finance"]) } }));
    expect(res.status).toBe(201);
    const draft = InterviewSchema.parse(await res.json());
    expect(draft.status).toBe("draft");
    const publish = await app.request(req(`${base()}/${draft.id}/publish`, { method: "POST", body: { baseRevision: 1 } }));
    expect(publish.status).toBe(400);
  });

  it("revision-checks saves and publish: a stale base gets 409 with the current interview", async () => {
    const draft = InterviewSchema.parse(await (await app.request(req(base(), { method: "POST", body: { draft: ready } }))).json());
    const saved = await app.request(req(`${base()}/${draft.id}`, { method: "PUT", body: { baseRevision: 1, draft: { ...ready, purpose: "Mine" } } }));
    expect(saved.status).toBe(200);
    const stale = await app.request(req(`${base()}/${draft.id}`, { method: "PUT", body: { baseRevision: 1, draft: { ...ready, purpose: "Theirs" } } }));
    expect(stale.status).toBe(409);
    expect((await stale.json()).current.draft.purpose).toBe("Mine");
    const publishStale = await app.request(req(`${base()}/${draft.id}/publish`, { method: "POST", body: { baseRevision: 1 } }));
    expect(publishStale.status).toBe(409);
  });

  it("makes member writes forbidden", async () => {
    expect((await app.request(req(base(), { method: "POST", actor: "member", body: { draft: ready } }))).status).toBe(403);
  });

  it.each(["list", "draft", "invitations", "personas"])("restricts interview planning reads of %s to admins", async (kind) => {
    const draft = InterviewSchema.parse(await (await app.request(req(base(), { method: "POST", body: { draft: ready } }))).json());
    const path = {
      list: base(),
      draft: `${base()}/${draft.id}`,
      invitations: `${base()}/${draft.id}/invitations`,
      personas: "/api/discovery/voice/personas",
    }[kind]!;
    const member = await app.request(req(path, { actor: "member" }));
    expect(member.status).toBe(403);
    expect(await member.json()).toEqual({ error: "forbidden" });
    expect((await app.request(req(path))).status).toBe(200);
  });

  it("invites idempotently, even for two concurrent identical batches", async () => {
    const interview = await published();
    const batch = { people: [person(1), person(2), { ...person(1), email: "PERSON1@acme.example" }] };
    const results = await Promise.all([0, 1].map(() => app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: batch }))));
    const bodies = await Promise.all(results.map((r) => r.json()));
    expect(bodies.reduce((sum, b) => sum + b.added, 0)).toBe(2);
    const list = InvitationListSchema.parse(await (await app.request(req(`${base()}/${interview.id}/invitations`))).json());
    expect(list.items).toHaveLength(2);
    expect(list.counts.invited).toBe(2);
    expect(sent.map((s) => s.to).sort()).toEqual(["person1@acme.example", "person2@acme.example"]);
  });

  it("stores outside emails as an HMAC and ciphertext, never in plain text", async () => {
    const interview = await published();
    await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [person(7)] } }));
    const rows = await handle.db.selectFrom("discovery_participants").selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain("person7@acme.example");
    expect(rows[0].email_hmac).toMatch(/^[a-f0-9]{64}$/);
  });

  it("only invites to a published interview", async () => {
    const draft = InterviewSchema.parse(await (await app.request(req(base(), { method: "POST", body: { draft: ready } }))).json());
    expect((await app.request(req(`${base()}/${draft.id}/invitations`, { method: "POST", body: { people: [person(1)] } }))).status).toBe(400);
  });

  it("sends members an inbox item instead of an email", async () => {
    const interview = await published();
    await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [{ kind: "member", actorId: "user_9", displayName: "Maya Lind", roleLabel: "Finance lead", teamLabel: "Finance" }] } }));
    expect(inbox).toEqual([{ actorId: "user_9", reminder: false }]);
    expect(sent).toEqual([]);
  });

  it("reports invitation delivery and skips reminders without a channel without spending attempts", async () => {
    const interview = await published();
    const member = { kind: "member" as const, actorId: "user_9", displayName: "Maya Lind", roleLabel: "Finance lead", teamLabel: "Finance" };
    const invite = (people: unknown[]) => app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people } }));
    const first = InvitationBatchResultSchema.parse(await (await invite([person(1), member])).json());
    expect(first).toEqual({ added: 2, alreadyInvited: 0, delivered: 2, notDelivered: 0 });
    // A retry adds nobody, so it delivers nothing.
    expect(InvitationBatchResultSchema.parse(await (await invite([person(1), member])).json())).toEqual({ added: 0, alreadyInvited: 2, delivered: 0, notDelivered: 0 });

    // No mailer and no inbox (the default at startup today): invitations are stored, none is delivered.
    const key = hostKeyFromBytes(randomBytes(32));
    const silent = new InterviewService({ db: handle.db as never, hostKey: async () => key, now: () => clock });
    expect(await silent.invite(pid, interview.id, { people: [person(2), { ...member, actorId: "user_10" }], message: "", dueAt: null })).toEqual({ added: 2, alreadyInvited: 0, delivered: 0, notDelivered: 2 });
    expect(InvitationListSchema.parse(await (await app.request(req(`${base()}/${interview.id}/invitations`))).json()).items).toHaveLength(4);

    // A send that throws counts as not delivered.
    const failing = new InterviewService({ db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => {}, mailer: { sendInvite: async () => { throw new Error("smtp down"); } } });
    expect(await failing.invite(pid, interview.id, { people: [person(3)], message: "", dueAt: null })).toMatchObject({ added: 1, delivered: 0, notDelivered: 1 });

    clock = new Date("2026-12-09T09:00:01.000Z");
    const ids = (await handle.db.selectFrom("discovery_invitations").select("id").execute()).map((row) => row.id);
    const reminded = RemindResultSchema.parse(await silent.remind(pid, interview.id, ids));
    expect(reminded).toEqual({ reminded: [], skipped: ids.map((id) => ({ id, reason: "no_channel" })), delivered: 0, notDelivered: 0 });
    const list = await silent.invitations(pid, interview.id);
    expect(list.items.map((row) => [row.remindCount, row.lastRemindedAt])).toEqual(ids.map(() => [0, null]));
  });

  it("allows an immediate reminder retry when the adapter rejects delivery", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    let rejectDelivery = false;
    const service = new InterviewService({
      db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => undefined,
      mailer: { sendInvite: async () => rejectDelivery ? "not_delivered" : undefined },
    });
    await service.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await service.invitations(pid, interview.id)).items;
    clock = new Date("2026-12-09T09:00:00.000Z");
    rejectDelivery = true;
    expect(RemindResultSchema.parse(await service.remind(pid, interview.id, [row!.id]))).toEqual({
      reminded: [], skipped: [{ id: row!.id, reason: "delivery_failed" }], delivered: 0, notDelivered: 1,
    });
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 0, lastRemindedAt: null });
    rejectDelivery = false;
    expect(await service.remind(pid, interview.id, [row!.id])).toMatchObject({ reminded: [row!.id], delivered: 1 });
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 1, lastRemindedAt: clock.toISOString() });
  });

  it("keeps a reminder reserved when the adapter throws with an unknown delivery outcome", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    let reminderCalls = 0;
    const options = {
      db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => undefined,
      mailer: { sendInvite: async ({ reminder }: { reminder: boolean }) => {
        if (!reminder) return;
        reminderCalls += 1;
        throw new Error("lost acknowledgement");
      } },
    };
    const first = new InterviewService(options);
    await first.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await first.invitations(pid, interview.id)).items;
    clock = new Date("2026-12-09T09:00:00.000Z");
    expect(RemindResultSchema.parse(await first.remind(pid, interview.id, [row!.id]))).toEqual({
      reminded: [], skipped: [{ id: row!.id, reason: "delivery_unknown" }], delivered: 0, notDelivered: 0,
    });
    clock = new Date("2026-12-09T10:00:00.000Z");
    const restarted = new InterviewService({ ...options, mailer: { ...options.mailer, reminderIdempotencyScope: "mail-v2" } });
    expect(await restarted.remind(pid, interview.id, [row!.id])).toMatchObject({ delivered: 0, skipped: [{ id: row!.id, reason: "delivery_unknown" }] });
    expect(reminderCalls).toBe(1);
  });

  it("retries an ambiguous reminder only in the same scope and keeps its delivery key after a restart", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    const callKeys: Array<string | undefined> = [];
    const deliveredKeys = new Set<string>();
    const sendInvite = async ({ reminder, idempotencyKey }: { reminder: boolean; idempotencyKey?: string }) => {
      if (!reminder) return;
      callKeys.push(idempotencyKey);
      if (idempotencyKey && deliveredKeys.has(idempotencyKey)) return;
      if (idempotencyKey) deliveredKeys.add(idempotencyKey);
      throw new Error("relay accepted the reminder but the acknowledgement was lost");
    };
    const options = { db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => undefined };
    const first = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v1" } });
    await first.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await first.invitations(pid, interview.id)).items;
    clock = new Date("2026-12-09T09:00:00.000Z");
    await first.remind(pid, interview.id, [row!.id]);

    expect(callKeys).toEqual([expect.any(String)]);
    const switched = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v2" } });
    expect(await switched.remind(pid, interview.id, [row!.id])).toMatchObject({ skipped: [{ id: row!.id, reason: "delivery_unknown" }] });
    const restarted = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v1" } });
    expect(await restarted.remind(pid, interview.id, [row!.id])).toEqual({ reminded: [row!.id], skipped: [], delivered: 1, notDelivered: 0 });
    expect(callKeys).toEqual([callKeys[0], callKeys[0]]);
    expect(deliveredKeys.size).toBe(1);
    expect((await restarted.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 1, lastRemindedAt: clock.toISOString() });
  });

  it("keeps a recovered attempt reserved when the earlier lease holder returns late", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    const firstKey = Promise.withResolvers<string | undefined>();
    const secondKey = Promise.withResolvers<string | undefined>();
    const firstResult = Promise.withResolvers<"not_delivered">();
    const secondResult = Promise.withResolvers<void>();
    let attempts = 0;
    const service = new InterviewService({
      db: handle.db as never, hostKey: async () => key, now: () => clock,
      mailer: {
        reminderIdempotencyScope: "mail-v1",
        sendInvite: async ({ reminder, idempotencyKey }) => {
          if (!reminder) return;
          attempts += 1;
          if (attempts === 1) {
            firstKey.resolve(idempotencyKey);
            return firstResult.promise;
          }
          secondKey.resolve(idempotencyKey);
          return secondResult.promise;
        },
      },
    });
    await service.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await service.invitations(pid, interview.id)).items;
    clock = new Date("2026-12-09T09:00:00.000Z");
    const first = service.remind(pid, interview.id, [row!.id]);
    const firstDeliveryKey = await firstKey.promise;
    clock = new Date("2026-12-09T09:06:00.000Z");
    const retry = service.remind(pid, interview.id, [row!.id]);
    try {
      expect(await Promise.race([secondKey.promise, retry.then(() => undefined)])).toBe(firstDeliveryKey);
      firstResult.resolve("not_delivered");
      expect(await first).toMatchObject({ skipped: [{ id: row!.id, reason: "in_flight" }], notDelivered: 0 });
    } finally {
      firstResult.resolve("not_delivered");
      secondResult.resolve();
    }
    expect(await retry).toEqual({ reminded: [row!.id], skipped: [], delivered: 1, notDelivered: 0 });
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 1 });
  });

  it("preserves a timestamp-only claim from version two without replaying it", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    let reminderCalls = 0;
    const service = new InterviewService({
      db: handle.db as never, hostKey: async () => key, now: () => clock,
      mailer: { reminderIdempotencyScope: "mail-v1", sendInvite: async ({ reminder }) => { if (reminder) reminderCalls += 1; } },
    });
    await service.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await service.invitations(pid, interview.id)).items;
    clock = new Date("2026-12-09T09:00:00.000Z");
    await sql`ALTER TABLE discovery_invitations DROP COLUMN reminder_claim_id, DROP COLUMN reminder_claim_scope`.execute(handle.db);
    await handle.db.updateTable("discovery_invitations").set({ reminder_claimed_at: clock }).where("id", "=", row!.id).execute();
    await handle.db.deleteFrom("discovery_schema_migrations").where("version", "=", 4).execute();

    expect(await runDiscoveryMigrations(handle.db)).toEqual([4]);
    expect(await service.remind(pid, interview.id, [row!.id])).toMatchObject({ skipped: [{ id: row!.id, reason: "delivery_unknown" }] });
    expect(reminderCalls).toBe(0);
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 0 });
    // The unresolved status is stored, and a day later the legacy send is settled as sent.
    const unresolvedAt = clock;
    expect(await handle.db.selectFrom("discovery_invitations").select("reminder_unresolved_at").where("id", "=", row!.id).executeTakeFirstOrThrow()).toEqual({ reminder_unresolved_at: unresolvedAt });
    clock = new Date("2026-12-10T08:59:00.000Z");
    expect(await service.reconcileReminders()).toBe(0);
    clock = new Date("2026-12-10T09:00:00.000Z");
    expect(await service.reconcileReminders()).toBe(1);
    expect(reminderCalls).toBe(0);
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 1, lastRemindedAt: unresolvedAt.toISOString() });
    expect(await handle.db.selectFrom("discovery_invitations").select(["reminder_claim_id", "reminder_unresolved_at"]).where("id", "=", row!.id).executeTakeFirstOrThrow()).toEqual({ reminder_claim_id: null, reminder_unresolved_at: null });
  });

  it("keeps the reminder key while an earlier attempt can still deliver, even when a retry is refused", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    const keys: Array<string | undefined> = [];
    const landed = new Set<string>();
    const service = new InterviewService({
      db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => undefined, deliveryTimeoutMs: 20,
      mailer: {
        reminderIdempotencyScope: "mail-v1",
        sendInvite: async ({ reminder, idempotencyKey }) => {
          if (!reminder) return undefined;
          keys.push(idempotencyKey);
          if (idempotencyKey && landed.has(idempotencyKey)) return undefined;
          // The first call outlives our timeout: the relay still holds it and may deliver.
          if (keys.length === 1) return new Promise<void>(() => undefined);
          // The relay refuses a duplicate of a call it is still working on.
          return "not_delivered";
        },
      },
    });
    await service.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await service.invitations(pid, interview.id)).items;
    const unresolved = { reminded: [], skipped: [{ id: row!.id, reason: "delivery_unknown" }], delivered: 0, notDelivered: 0 };
    clock = new Date("2026-12-09T09:00:00.000Z");
    expect(RemindResultSchema.parse(await service.remind(pid, interview.id, [row!.id]))).toEqual(unresolved);
    // The refusal says nothing about the first call, so the reminder stays unresolved under its key.
    expect(RemindResultSchema.parse(await service.remind(pid, interview.id, [row!.id]))).toEqual(unresolved);
    expect(RemindResultSchema.parse(await service.remind(pid, interview.id, [row!.id]))).toEqual(unresolved);
    expect(keys).toEqual([expect.any(String), keys[0], keys[0]]);
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 0 });

    // The first call lands. The same key confirms it, and the person was reminded once.
    landed.add(keys[0]!);
    expect(await service.remind(pid, interview.id, [row!.id])).toEqual({ reminded: [row!.id], skipped: [], delivered: 1, notDelivered: 0 });
    expect(keys).toEqual([keys[0], keys[0], keys[0], keys[0]]);
    expect((await service.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 1 });
  });

  it("settles a claim from a replaced delivery scope as sent after a day instead of replaying or wedging it", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    const keys: Array<string | undefined> = [];
    const options = { db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => undefined };
    const sendInvite = async ({ reminder, idempotencyKey }: { reminder: boolean; idempotencyKey?: string }) => {
      if (!reminder) return;
      keys.push(idempotencyKey);
      if (keys.length === 1) throw new Error("lost acknowledgement");
    };
    const first = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v1" } });
    await first.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await first.invitations(pid, interview.id)).items;
    clock = new Date("2026-12-09T09:00:00.000Z");
    expect(await first.remind(pid, interview.id, [row!.id])).toMatchObject({ skipped: [{ id: row!.id, reason: "delivery_unknown" }] });

    // The dedupe store was replaced: the old key can be neither replayed nor confirmed.
    const replaced = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v2" } });
    clock = new Date("2026-12-09T15:00:00.000Z");
    expect(await replaced.remind(pid, interview.id, [row!.id])).toMatchObject({ reminded: [], skipped: [{ id: row!.id, reason: "delivery_unknown" }] });
    expect(keys).toHaveLength(1);

    // A day after the ambiguous send it counts as one reminder, and the next one is a new reminder.
    clock = new Date("2026-12-10T09:00:00.000Z");
    expect(await replaced.remind(pid, interview.id, [row!.id])).toEqual({ reminded: [row!.id], skipped: [], delivered: 1, notDelivered: 0 });
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
    expect((await replaced.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 2, lastRemindedAt: clock.toISOString() });
    clock = new Date("2026-12-12T09:00:00.000Z");
    expect(await replaced.remind(pid, interview.id, [row!.id])).toMatchObject({ skipped: [{ id: row!.id, reason: "limit" }] });
  });

  it("keeps the reminder key after an adapter change until the delivery deadline has passed since the latest attempt", async () => {
    const interview = await published();
    const key = hostKeyFromBytes(randomBytes(32));
    const keys: Array<string | undefined> = [];
    let lost = true;
    const options = { db: handle.db as never, hostKey: async () => key, now: () => clock, warn: () => undefined };
    const sendInvite = async ({ reminder, idempotencyKey }: { reminder: boolean; idempotencyKey?: string }) => {
      if (!reminder) return;
      keys.push(idempotencyKey);
      if (lost) throw new Error("lost acknowledgement");
    };
    const first = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v1" } });
    await first.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
    const [row] = (await first.invitations(pid, interview.id)).items;
    const unknown = { reminded: [], skipped: [{ id: row!.id, reason: "delivery_unknown" }] };
    clock = new Date("2026-12-09T09:00:00.000Z");
    expect(await first.remind(pid, interview.id, [row!.id])).toMatchObject(unknown);
    // A day later the same key is tried again. Its acknowledgement is lost too, so it may still deliver.
    clock = new Date("2026-12-10T09:30:00.000Z");
    expect(await first.remind(pid, interview.id, [row!.id])).toMatchObject(unknown);
    expect(keys).toEqual([expect.any(String), keys[0]]);

    // Half an hour later the dedupe store is replaced. The first attempt is a day old, the latest is not.
    lost = false;
    const replaced = new InterviewService({ ...options, mailer: { sendInvite, reminderIdempotencyScope: "mail-v2" } });
    clock = new Date("2026-12-10T10:00:00.000Z");
    expect(await replaced.remind(pid, interview.id, [row!.id])).toMatchObject(unknown);
    expect(keys).toHaveLength(2);
    expect((await replaced.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 0, lastRemindedAt: null });
    clock = new Date("2026-12-11T09:29:00.000Z");
    expect(await replaced.reconcileReminders()).toBe(0);

    // The deadline has passed since the latest attempt: it counts as sent then, not a day earlier.
    clock = new Date("2026-12-11T09:30:00.000Z");
    expect(await replaced.reconcileReminders()).toBe(1);
    expect((await replaced.invitations(pid, interview.id)).items[0]).toMatchObject({ remindCount: 1, lastRemindedAt: "2026-12-10T09:30:00.000Z" });
    expect(await replaced.remind(pid, interview.id, [row!.id])).toEqual({ reminded: [row!.id], skipped: [], delivered: 1, notDelivered: 0 });
    expect(keys).toHaveLength(3);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("sweeps reminder claims it can act on before the batch limit, and continues after the last programme of a full batch", async () => {
    const key = hostKeyFromBytes(randomBytes(32));
    const warnings: string[] = [];
    const service = new InterviewService({
      db: handle.db as never, hostKey: async () => key, now: () => clock, warn: (event) => { warnings.push(event); },
      mailer: { reminderIdempotencyScope: "mail-v2", sendInvite: async () => undefined },
    });
    // Six programmes, one unresolved claim each, attempted two days ago.
    const first = pid;
    const programmes: Array<{ pid: string; invitation: string }> = [];
    for (let n = 0; n < 6; n += 1) {
      if (n > 0) pid = (await (await app.request(req("/api/discovery/programmes", { method: "POST", body: { ...programmeBody, title: `Programme ${n}` } }))).json()).programme.id;
      const interview = await published();
      await service.invite(pid, interview.id, { people: [person(1)], message: "", dueAt: null });
      programmes.push({ pid, invitation: (await service.invitations(pid, interview.id)).items[0]!.id });
    }
    pid = first;
    programmes.sort((a, b) => (a.pid < b.pid ? -1 : 1));
    clock = new Date("2026-12-12T09:00:00.000Z");
    const attempted = new Date("2026-12-10T09:00:00.000Z");
    // In ID order: two claims in the current scope (only Remind can retry those), three from a
    // replaced scope (settled by the sweep), and one more in the current scope.
    for (const [n, programme] of programmes.entries()) {
      await handle.db.updateTable("discovery_invitations").set({
        reminder_claim_id: randomUUID(), reminder_claim_scope: n >= 2 && n <= 4 ? "mail-v1" : "mail-v2", reminder_unresolved_at: attempted, reminder_attempted_at: attempted,
      }).where("id", "=", programme.invitation).execute();
    }
    // The first replaced-scope claim cannot be settled: its write fails every time.
    await sql`ALTER TABLE discovery_invitations ADD CONSTRAINT test_stuck CHECK (id <> ${sql.lit(programmes[2]!.invitation)} OR remind_count = 0)`.execute(handle.db);
    const reminded = async () => {
      const rows = await handle.db.selectFrom("discovery_invitations").select(["id", "remind_count"]).execute();
      return programmes.map(({ invitation }) => rows.find((row) => row.id === invitation)!.remind_count);
    };

    // Two programmes per sweep. The two it cannot act on are not allowed to fill the batch.
    expect(await service.reconcileReminders(clock, 2)).toBe(1);
    expect(await reminded()).toEqual([0, 0, 0, 1, 0, 0]);
    expect(warnings).toEqual(["discovery_reminder_reconcile_failed"]);
    // The next sweep continues after the last programme it read, not at the one that keeps failing.
    expect(await service.reconcileReminders(clock, 2)).toBe(1);
    expect(await reminded()).toEqual([0, 0, 0, 1, 1, 0]);
    expect(warnings).toEqual(["discovery_reminder_reconcile_failed"]);
    // Then it starts over, and the failing programme is tried and reported again.
    expect(await service.reconcileReminders(clock, 2)).toBe(0);
    expect(warnings).toEqual(["discovery_reminder_reconcile_failed", "discovery_reminder_reconcile_failed"]);
  });

  it("reminds at most twice per person, 24 h apart, and once under a double click", async () => {
    const interview = await published();
    await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [person(1)] } }));
    const [row] = InvitationListSchema.parse(await (await app.request(req(`${base()}/${interview.id}/invitations`))).json()).items;
    const remind = () => app.request(req(`${base()}/${interview.id}/invitations/remind`, { method: "POST", body: { invitationIds: [row!.id] } }));

    expect((await (await remind()).json()).skipped).toEqual([{ id: row!.id, reason: "too_soon" }]);
    clock = new Date("2026-12-09T09:00:00.000Z");
    const double = await Promise.all([remind(), remind()]);
    const reminded = (await Promise.all(double.map((r) => r.json()))).flatMap((b) => b.reminded);
    expect(reminded).toEqual([row!.id]);
    clock = new Date("2026-12-10T09:00:01.000Z");
    expect((await (await remind()).json()).reminded).toEqual([row!.id]);
    clock = new Date("2026-12-12T09:00:00.000Z");
    expect((await (await remind()).json()).skipped).toEqual([{ id: row!.id, reason: "limit" }]);
    expect(sent.filter((s) => s.reminder)).toHaveLength(2);
  });

  it("shows the organiser status by name with no content fields, and feeds home coverage", async () => {
    const interview = await published();
    await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [person(1), person(2)] } }));
    const list = await (await app.request(req(`${base()}/${interview.id}/invitations`))).json();
    expect(Object.keys(list.items[0]).sort()).toEqual(["dueAt", "id", "invitedAt", "lastRemindedAt", "participant", "progress", "remindCount", "status"]);
    expect(JSON.stringify(list)).not.toContain("@acme.example");
    const overview = await (await app.request(req(`/api/discovery/programmes/${pid}/overview`))).json();
    expect(overview.stats[0]).toMatchObject({ value: 0, detail: "of 2 invited" });
    expect(overview.coverage.find((row: { team: string }) => row.team === "Finance")).toMatchObject({ invited: 2, done: 0, status: "in_progress" });
    const status = await (await app.request(req("/api/discovery/status"))).json();
    expect(status.counts.interviews).toBe(1);
  });

  it("keeps a retried batch idempotent at the invitation cap, and counts only new rows against it", async () => {
    const limits = INTERVIEW_LIMITS as { invitesPerProgrammeMax: number };
    const saved = limits.invitesPerProgrammeMax;
    limits.invitesPerProgrammeMax = 2;
    try {
      const interview = await published();
      const send = (people: unknown[]) => app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people } }));
      expect((await send([person(1), person(2)])).ok).toBe(true);
      const retry = await send([person(1), person(2)]);
      expect(retry.ok).toBe(true);
      expect(await retry.json()).toEqual({ added: 0, alreadyInvited: 2, delivered: 0, notDelivered: 0 });
      expect((await send([person(1), person(3)])).status).toBe(429);
    } finally {
      limits.invitesPerProgrammeMax = saved;
    }
  });

  it("keeps publishedAt empty when a never-published draft is archived", async () => {
    const draft = InterviewSchema.parse(await (await app.request(req(base(), { method: "POST", body: { draft: ready } }))).json());
    const res = await app.request(req(`${base()}/${draft.id}/archive`, { method: "POST", body: { baseRevision: draft.revision } }));
    const json = await res.json();
    expect([res.status, json]).toEqual([200, expect.anything()]);
    const archived = InterviewSchema.parse(json);
    expect(archived).toMatchObject({ status: "archived", publishedAt: null });
  });

  it("counts a team called __proto__ as a team, without touching shared objects", async () => {
    const interview = await published();
    await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [{ ...person(1), teamLabel: "__proto__" }] } }));
    const coverage = await runtime.interviews!.coverage(pid);
    expect(Object.keys(coverage.byTeam)).toEqual(["__proto__"]);
    expect(coverage.byTeam["__proto__"]).toEqual({ invited: 1, done: 0 });
    expect(({} as Record<string, unknown>).invited).toBeUndefined();
  });

  it("caps interviews per programme so one page lists them all", async () => {
    const limits = INTERVIEW_LIMITS as { interviewsPerProgrammeMax: number };
    const saved = limits.interviewsPerProgrammeMax;
    limits.interviewsPerProgrammeMax = 2;
    try {
      for (let i = 0; i < 2; i++) expect((await app.request(req(base(), { method: "POST", body: { draft: ready } }))).status).toBe(201);
      const third = await app.request(req(base(), { method: "POST", body: { draft: ready } }));
      expect(third.status).toBe(429);
    } finally {
      limits.interviewsPerProgrammeMax = saved;
    }
  });

  it("spends no reminder when the email key cannot load", async () => {
    const interview = await published();
    await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [person(1)] } }));
    clock = new Date("2026-12-09T10:00:00.000Z");
    const broken = new InterviewService({ db: handle.db as never, hostKey: async () => { throw new Error("key unavailable"); }, now: () => clock, mailer: { sendInvite: async () => undefined } });
    const [row] = await handle.db.selectFrom("discovery_invitations").select(["id"]).execute();
    await expect(broken.remind(pid, interview.id, [row.id])).rejects.toThrow();
    const after = await handle.db.selectFrom("discovery_invitations").select(["remind_count", "last_reminded_at"]).where("id", "=", row.id).executeTakeFirstOrThrow();
    expect(after).toEqual({ remind_count: 0, last_reminded_at: null });
  });

  it("returns the due date that was saved, also east of UTC", async () => {
    const tz = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      const interview = await published();
      await app.request(req(`${base()}/${interview.id}/invitations`, { method: "POST", body: { people: [person(1)], dueAt: "2026-12-20" } }));
      const list = InvitationListSchema.parse(await (await app.request(req(`${base()}/${interview.id}/invitations`))).json());
      expect(list.items[0]!.dueAt).toBe("2026-12-20");
    } finally {
      process.env.TZ = tz;
    }
  });

  it("lists voice personas without provider names", async () => {
    const res = await (await app.request(req("/api/discovery/voice/personas"))).json();
    expect(res.items).toEqual(["Juniper", "Sage", "Ember", "Atlas"]);
  });
});
