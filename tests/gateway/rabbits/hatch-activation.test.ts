import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_RABBIT_SLIDERS, compileRabbitInstructions, RABBIT_DEFAULT_BUDGET_MICRO_USD, RabbitListResponseSchema,
  HatchDraftResponseSchema, HatchCommitResponseSchema,
} from "@matrix-os/contracts/rabbits";
import { FREE_MANAGED_MODEL_ID, MATRIX_PI_CHAT_INSTANCE_ID } from "@matrix-os/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import { createCustomBotChats } from "../../../packages/gateway/src/bots/custom-direct-chat.js";
import { createBotInstantiation, ensureBotWorkspace } from "../../../packages/gateway/src/bots/instantiation.js";
import { createBotRecipeCatalog } from "../../../packages/gateway/src/bots/recipe-catalog.js";
import { createBotOperationsRepository } from "../../../packages/gateway/src/bots/repositories/operations.js";
import { ChatAgentStore } from "../../../packages/gateway/src/chat/agent-store.js";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { HatchDraftRepository } from "../../../packages/gateway/src/rabbits/drafts.js";
import { startRabbits } from "../../../packages/gateway/src/startup/rabbits.js";
import { createBotStateDatabase, OWNER } from "../bots/bot-state-support.js";

const owner = { type: "personal", ownerId: OWNER } as const;
const settings = { name: "Pixel", purpose: "Summarize today's notes", autonomy: "ask_all", dailyBudgetMicroUsd: null,
  workIdentity: { email: "pixel@example.test" } } as const;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

async function setup() {
  const database = await createBotStateDatabase();
  const home = await mkdtemp(join(tmpdir(), "matrix-hatch-activation-"));
  const db = database.db as unknown as Kysely<ChatDatabase>;
  const agents = new ChatAgentStore({ db, homePath: home });
  const chats = new ChatRepository(db);
  cleanups.push(() => rm(home, { recursive: true, force: true }), () => database.destroy(), () => agents.close());
  await agents.bootstrap();
  const faults = { afterActivation: undefined as (() => Promise<void>) | undefined, abortActivation: false,
    beforeReservation: undefined as (() => Promise<void>) | undefined };
  const instantiation = createBotInstantiation({
    db: database.db,
    chats: {
      withTransaction: <T>(work: (repository: ChatRepository) => Promise<T>) => chats.withTransaction(async (trx) => {
        const result = await work(trx);
        if (faults.abortActivation) throw new Error("Hatch activation transaction interrupted");
        return result;
      }),
    },
    agents, recipes: createBotRecipeCatalog(),
    // The last await of a creation before it reserves its operation.
    validateSelection: async () => { await faults.beforeReservation?.(); },
    ensureWorkspace: (botId) => ensureBotWorkspace(home, botId),
  });
  const observeCreation = new Proxy(instantiation, { get(target, key, receiver) {
    const member: unknown = Reflect.get(target, key, receiver);
    if ((key !== "createCustom" && key !== "createHatched") || typeof member !== "function") return member;
    return async (...args: unknown[]) => {
      const result: unknown = await Reflect.apply(member, target, args);
      await faults.afterActivation?.();
      return result;
    };
  } });
  const rabbits = await startRabbits({
    ownerDb: db, agents, featureGate: { isEnabled: async () => true },
    bots: { instantiation: observeCreation },
    getPrincipal: (context) => context.req.header("x-test-token")
      ? { userId: OWNER, source: "jwt", scopes: ["rabbits.write", "rabbits.read"] }
      : { userId: OWNER, source: "jwt" },
  });
  cleanups.push(() => rabbits.close());
  const app = new Hono();
  app.route("/", rabbits.routes);
  const request = (path: string, method = "GET", data?: unknown, token = false) => app.request(path, {
    method, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    headers: { "content-type": "application/json", ...(token ? { "x-test-token": "1" } : {}) },
  });
  const createDraft = async (token = false) => {
    const response = await request("/api/rabbits/drafts", "POST", { clientRequestId: "req_activation_draft", payload: settings }, token);
    expect(response.status).toBe(201);
    return HatchDraftResponseSchema.parse(await response.json()).draft;
  };
  const savedAuthority = async (response: Response) => {
    const { rabbitId } = HatchCommitResponseSchema.parse(await response.json());
    const result = await sql<{ autonomy: string; work_identity: unknown; budget: number | null }>`
      SELECT autonomy, work_identity, daily_budget_micro_usd::integer AS budget
      FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${rabbitId}`.execute(database.db);
    return result.rows[0];
  };
  return { db: database.db, agents, instantiation, direct: createCustomBotChats({ chats, agents }), faults, request, createDraft, savedAuthority };
}

describe("Hatch activation", () => {
  it("publishes the chosen profile and the finished draft in the same commit as the direct Chat", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    const observed: Array<{ chat: string | null; autonomy?: string; identity: unknown; finished: boolean }> = [];
    h.faults.afterActivation = async () => {
      const [agent] = await h.agents.list(owner);
      const chat = await h.direct.directChat(owner, agent!.id);
      const { rows: [profile] } = await sql<{ autonomy: string; work_identity: unknown }>`
        SELECT autonomy, work_identity FROM rabbit_profiles WHERE owner_id = ${OWNER} AND rabbit_id = ${agent!.id}`.execute(h.db);
      const committed = HatchDraftResponseSchema.parse(await (await h.request(path)).json()).draft;
      observed.push({ chat, autonomy: profile?.autonomy, identity: profile?.work_identity, finished: committed.hatchedRabbitId === agent!.id });
    };
    const response = await h.request(`${path}/hatch`, "POST", { baseRevision: draft.revision, clientRequestId: "req_hatch_activate", confirmSettings: true });
    expect(response.status).toBe(201);
    expect(observed).toEqual([{ chat: expect.any(String), autonomy: "ask_all", identity: settings.workIdentity, finished: true }]);
  });

  it("keeps a failed activation hidden from profile, handle, Chat and reconciliation until retry commits it", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    const request = { baseRevision: draft.revision, clientRequestId: "req_hatch_restart" };
    h.faults.abortActivation = true;
    expect((await h.request(`${path}/hatch`, "POST", request)).status).toBe(503);
    const [agent] = await h.agents.list(owner);
    expect(agent).toBeDefined();
    h.faults.abortActivation = false;
    const operations = createBotOperationsRepository(h.db);
    const unfinished = await operations.listUnfinished({ olderThan: "2100-01-01T00:00:00.000Z" });
    expect(unfinished).toHaveLength(1);
    expect(await operations.listUnfinished({ olderThan: "2100-01-01T00:00:00.000Z", excludeRecovery: true })).toEqual([]);
    await h.instantiation.resume(unfinished[0]!);
    expect(await h.direct.directChat(owner, agent!.id)).toBeNull();
    await expect(h.direct.ensureDirectChat(owner, agent!.id)).rejects.toMatchObject({ code: "unavailable" });
    // A rollback can have backfilled the raw agent file. The new bundle still hides and protects that row.
    await sql`INSERT INTO rabbit_profiles (owner_id, rabbit_id, handle, career, look, created_at, updated_at)
      VALUES (${OWNER}, ${agent!.id}, 'pixel', 'Assistant', '{"colour":"sky","ears":"up","eyes":"pill","accessory":"none"}'::jsonb, now(), now())`.execute(h.db);
    const gallery = RabbitListResponseSchema.parse(await (await h.request("/api/rabbits")).json());
    expect(gallery.rabbits.map((rabbit) => rabbit.rabbitId)).not.toContain(agent!.id);
    expect((await h.request(`/api/rabbits/${agent!.id}/profile`)).status).toBe(404);
    expect((await h.request(`/api/rabbits/${agent!.id}`, "PATCH", { baseRevision: 1, look: { colour: "sky", ears: "up", eyes: "pill", accessory: "none" } })).status).toBe(404);
    expect((await h.request("/api/rabbits/resolve-handle?handle=pixel")).status).toBe(404);
    const retired = await h.agents.update(owner, agent!.id, { baseRevision: agent!.revision, archived: true });
    expect((await h.request(`/api/rabbits/${agent!.id}/unarchive`, "POST", {})).status).toBe(404);
    expect(await h.agents.get(owner, agent!.id)).toMatchObject({ archived: true });
    await h.agents.update(owner, agent!.id, { baseRevision: retired.revision, archived: false });
    const held = HatchDraftResponseSchema.parse(await (await h.request(path)).json()).draft;
    expect(held).toMatchObject({ hatchRequestId: request.clientRequestId, hatchedRabbitId: null });
    const retried = await h.request(`${path}/hatch`, "POST", request);
    expect(retried.status).toBe(200);
    expect(HatchCommitResponseSchema.parse(await retried.json()).rabbitId).toBe(agent!.id);
    expect(await h.direct.ensureDirectChat(owner, agent!.id)).toBeTruthy();
    expect((await h.request("/api/rabbits/resolve-handle?handle=pixel")).status).toBe(200);
  });

  it("commits working hours and the reports-to link with the activation, and leaves neither when it fails", async () => {
    const h = await setup();
    const workHours = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz: "Europe/Stockholm" };
    const created = await h.request("/api/rabbits/drafts", "POST", { clientRequestId: "req_hours_draft",
      payload: { name: "Pixel", purpose: "Summarize today's notes", workHours, reportsTo: { kind: "person", ref: "Sam" } } });
    const draft = HatchDraftResponseSchema.parse(await created.json()).draft;
    const path = `/api/rabbits/drafts/${draft.draftId}/hatch`;
    const request = { baseRevision: draft.revision, clientRequestId: "req_hatch_hours" };
    const saved = async () => ({
      hours: (await sql<{ work_hours: unknown }>`SELECT work_hours FROM rabbit_profiles WHERE owner_id = ${OWNER} AND NOT is_matrix_rabbit`.execute(h.db)).rows,
      links: (await sql<{ from_ref: string; to_kind: string; to_ref: string; kind: string }>`
        SELECT from_ref, to_kind, to_ref, kind FROM rabbit_relationships WHERE owner_id = ${OWNER}`.execute(h.db)).rows,
    });
    h.faults.abortActivation = true;
    expect((await h.request(path, "POST", request)).status).toBe(503);
    expect(await saved()).toEqual({ hours: [], links: [] });
    h.faults.abortActivation = false;
    const retried = await h.request(path, "POST", request);
    expect(retried.status).toBe(200);
    const { rabbitId } = HatchCommitResponseSchema.parse(await retried.json());
    expect(await saved()).toEqual({ hours: [{ work_hours: workHours }], links: [{ from_ref: rabbitId, to_kind: "person", to_ref: "Sam", kind: "reports_to" }] });
    // A replay of the finished hatch adds no second link.
    expect((await h.request(path, "POST", request)).status).toBe(200);
    expect((await saved()).links).toHaveLength(1);
  });

  it("keeps a draft whose reserved rabbit was never finished through Start over and expiry, until its hatch settles (Codex P1)", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    const request = { baseRevision: draft.revision, clientRequestId: "req_hatch_reserved" };
    h.faults.abortActivation = true;
    expect((await h.request(`${path}/hatch`, "POST", request)).status).toBe(503);
    h.faults.abortActivation = false;
    // The rabbit's file exists and counts toward the owner's 100 agents, but nothing shows it yet.
    const [reserved] = await h.agents.list(owner);
    expect(reserved).toBeDefined();
    const drafts = new HatchDraftRepository(h.db as never, async () => undefined);
    // Start over, once the claim is older than any hatch call: the draft is the only way back to that file.
    await sql`UPDATE rabbit_hatch_drafts SET updated_at = now() - interval '3 minutes' WHERE draft_id = ${draft.draftId}`.execute(h.db);
    const startOver = await h.request(path, "DELETE", { baseRevision: draft.revision });
    expect([startOver.status, await startOver.json()]).toEqual([409, { code: "conflict", message: expect.any(String) }]);
    // Expiry: the sweep leaves it, and it can still be read, listed and resumed.
    await sql`UPDATE rabbit_hatch_drafts SET expires_at = now() - interval '1 second' WHERE draft_id = ${draft.draftId}`.execute(h.db);
    expect(await drafts.sweep()).toBe(0);
    expect(HatchDraftResponseSchema.parse(await (await h.request(path)).json()).draft).toMatchObject({ hatchRequestId: request.clientRequestId, hatchedRabbitId: null });
    const listed = await (await h.request("/api/rabbits/drafts")).json() as { drafts: { draftId: string }[] };
    expect(listed.drafts.map((entry) => entry.draftId)).toEqual([draft.draftId]);
    // Another request cannot take the expired draft over; the request that reserved the rabbit finishes it.
    expect((await h.request(`${path}/hatch`, "POST", { ...request, clientRequestId: "req_hatch_other" })).status).toBe(409);
    const resumed = await h.request(`${path}/hatch`, "POST", request);
    expect(resumed.status).toBe(200);
    expect(HatchCommitResponseSchema.parse(await resumed.json()).rabbitId).toBe(reserved!.id);
    expect(await h.agents.list(owner)).toHaveLength(1);
    // Settled: the expired draft is now swept like any other.
    expect(await drafts.sweep()).toBe(1);
    expect((await h.request(path)).status).toBe(404);
  });

  it("still discards and sweeps a claimed draft whose hatch never reserved a rabbit", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    const drafts = new HatchDraftRepository(h.db as never, async () => undefined);
    // A crash right after the claim: no operation, no file, nothing to come back to.
    await sql`UPDATE rabbit_hatch_drafts SET hatch_request_id = 'req_hatch_lost', updated_at = now() - interval '3 minutes',
      expires_at = now() - interval '1 second' WHERE draft_id = ${draft.draftId}`.execute(h.db);
    expect(await drafts.sweep()).toBe(1);
    expect((await h.request(path)).status).toBe(404);
    const second = HatchDraftResponseSchema.parse(await (await h.request("/api/rabbits/drafts", "POST", { clientRequestId: "req_activation_second", payload: settings })).json()).draft;
    await sql`UPDATE rabbit_hatch_drafts SET hatch_request_id = 'req_hatch_lost2', updated_at = now() - interval '3 minutes' WHERE draft_id = ${second.draftId}`.execute(h.db);
    expect((await h.request(`/api/rabbits/drafts/${second.draftId}`, "DELETE", { baseRevision: second.revision })).status).toBe(200);
    expect(await h.agents.list(owner)).toEqual([]);
  });

  it("reserves no rabbit when the draft was discarded while a slow Hatch had claimed it but not yet reserved (Codex r6 P1-3)", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    let discarded = 0;
    // The Hatch stalls after its claim. Two minutes on, the claim has no operation, so Start over removes the draft.
    h.faults.beforeReservation = async () => {
      h.faults.beforeReservation = undefined;
      await sql`UPDATE rabbit_hatch_drafts SET updated_at = now() - interval '3 minutes' WHERE draft_id = ${draft.draftId}`.execute(h.db);
      discarded = (await h.request(path, "DELETE", { baseRevision: draft.revision })).status;
    };
    const hatched = await h.request(`${path}/hatch`, "POST", { baseRevision: draft.revision, clientRequestId: "req_hatch_slow" });
    expect(discarded).toBe(200);
    expect([hatched.status, await hatched.json()]).toEqual([409, { code: "conflict", message: expect.any(String) }]);
    // Nothing is left behind: no agent file counting toward the owner's cap, and no operation only this draft could finish.
    expect(await h.agents.list(owner)).toEqual([]);
    const { rows } = await sql<{ count: number }>`SELECT count(*)::integer AS count FROM bot_operations WHERE owner_id = ${OWNER}`.execute(h.db);
    expect(rows[0]?.count).toBe(0);
    expect((await h.request(path)).status).toBe(404);
  });

  it("counts and lists an expired interrupted Hatch as an unfinished draft, however many newer drafts exist (Codex r6 P1-4)", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    h.faults.abortActivation = true;
    expect((await h.request(`${path}/hatch`, "POST", { baseRevision: draft.revision, clientRequestId: "req_hatch_interrupted" })).status).toBe(503);
    h.faults.abortActivation = false;
    await sql`UPDATE rabbit_hatch_drafts SET expires_at = now() - interval '1 second', updated_at = now() - interval '31 days'
      WHERE draft_id = ${draft.draftId}`.execute(h.db);
    const create = (index: number) => h.request("/api/rabbits/drafts", "POST", { clientRequestId: `req_newer_${index}`, payload: settings });
    const list = async () => (await (await h.request("/api/rabbits/drafts")).json() as { drafts: { draftId: string; updatedAt: string }[] }).drafts;
    // The interrupted Hatch is still recoverable by ID, so it is one of the owner's ten unfinished drafts.
    const created: number[] = [];
    for (let index = 0; index < 10; index += 1) created.push((await create(index)).status);
    expect(created).toEqual([...Array<number>(9).fill(201), 429]);
    expect(await list()).toHaveLength(10);
    expect((await list()).at(-1)).toMatchObject({ draftId: draft.draftId, hatchRequestId: "req_hatch_interrupted", hatchedRabbitId: null });
    // An owner who already had more than ten (created before the interrupted one counted) still sees it.
    await sql`INSERT INTO rabbit_hatch_drafts (owner_id, draft_id, client_request_id, step, source, payload, created_at, updated_at, expires_at)
      SELECT owner_id, 'hdr_' || repeat('e', 24), 'req_newer_extra', step, source, payload, now(), now(), now() + interval '30 days'
      FROM rabbit_hatch_drafts WHERE draft_id = ${draft.draftId}`.execute(h.db);
    const listed = await list();
    expect(listed).toHaveLength(10);
    expect(listed.map((entry) => entry.draftId)).toContain(draft.draftId);
    expect(listed.map((entry) => entry.updatedAt)).toEqual(listed.map((entry) => entry.updatedAt).sort().reverse());
    // Finishing it frees its slot.
    expect((await h.request(`${path}/hatch`, "POST", { baseRevision: draft.revision, clientRequestId: "req_hatch_interrupted" })).status).toBe(200);
    expect((await list()).map((entry) => entry.draftId)).not.toContain(draft.draftId);
  });

  it("holds a claimed draft against Start over from the moment its Hatch reserves a rabbit", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const path = `/api/rabbits/drafts/${draft.draftId}`;
    const request = { baseRevision: draft.revision, clientRequestId: "req_hatch_reserved_first" };
    h.faults.abortActivation = true;
    expect((await h.request(`${path}/hatch`, "POST", request)).status).toBe(503);
    h.faults.abortActivation = false;
    // The retry re-reads the claim under the draft's row lock before it touches the operation it already reserved.
    await sql`UPDATE rabbit_hatch_drafts SET updated_at = now() - interval '3 minutes' WHERE draft_id = ${draft.draftId}`.execute(h.db);
    let startOver = 0;
    h.faults.beforeReservation = async () => {
      h.faults.beforeReservation = undefined;
      startOver = (await h.request(path, "DELETE", { baseRevision: draft.revision })).status;
    };
    expect((await h.request(`${path}/hatch`, "POST", request)).status).toBe(200);
    expect(startOver).toBe(409);
    expect(await h.agents.list(owner)).toHaveLength(1);
  });

  it("uses safe defaults when the owner hatches a token-written draft without confirming the settings", async () => {
    const h = await setup();
    const draft = await h.createDraft(true);
    const path = `/api/rabbits/drafts/${draft.draftId}/hatch`;
    const request = { baseRevision: draft.revision, clientRequestId: "req_hatch_unconfirmed" };
    expect((await h.request(path, "POST", { ...request, confirmSettings: true }, true)).status).toBe(403);
    const result = await h.request(path, "POST", request);
    expect(result.status).toBe(201);
    expect(await h.savedAuthority(result)).toEqual({ autonomy: "ask_risky", work_identity: null, budget: RABBIT_DEFAULT_BUDGET_MICRO_USD });
  });

  it.each([false, true])("uses only the authority recorded on the original claim (owner confirmed: %s)", async (confirmed) => {
    const h = await setup();
    const draft = await h.createDraft(true);
    const path = `/api/rabbits/drafts/${draft.draftId}/hatch`;
    const request = { baseRevision: draft.revision, clientRequestId: "req_hatch_approval" };
    h.faults.abortActivation = true;
    expect((await h.request(path, "POST", confirmed ? { ...request, confirmSettings: true } : request, !confirmed)).status).toBe(503);
    h.faults.abortActivation = false;
    const resumed = await h.request(path, "POST", confirmed ? request : { ...request, confirmSettings: true }, confirmed);
    expect(resumed.status).toBe(200);
    expect(await h.savedAuthority(resumed)).toEqual(confirmed
      ? { autonomy: "ask_all", work_identity: settings.workIdentity, budget: null }
      : { autonomy: "ask_risky", work_identity: null, budget: RABBIT_DEFAULT_BUDGET_MICRO_USD });
  });

  it("finishes a pre-upgrade claim with its existing bot and safe defaults", async () => {
    const h = await setup();
    const draft = await h.createDraft();
    const clientRequestId = "req_hatch_legacy";
    await sql`UPDATE rabbit_hatch_drafts SET hatch_request_id = ${clientRequestId}
      WHERE owner_id = ${OWNER} AND draft_id = ${draft.draftId}`.execute(h.db);
    // The old Hatch used ordinary custom instantiation and committed the Chat before its profile.
    const old = await h.instantiation.createCustom(OWNER, {
      clientRequestId, name: settings.name, description: settings.purpose,
      instructions: compileRabbitInstructions({
        name: settings.name, career: "Assistant", purpose: settings.purpose, aspirations: [], traitChips: [], sliders: DEFAULT_RABBIT_SLIDERS,
      }),
      selection: { instanceId: MATRIX_PI_CHAT_INSTANCE_ID, model: FREE_MANAGED_MODEL_ID },
    });
    const result = await h.request(`/api/rabbits/drafts/${draft.draftId}/hatch`, "POST", {
      baseRevision: draft.revision, clientRequestId, confirmSettings: true,
    });
    expect(result.status).toBe(200);
    expect(HatchCommitResponseSchema.parse(await result.clone().json()).rabbitId).toBe(old.agent.id);
    expect(await h.savedAuthority(result)).toEqual({ autonomy: "ask_risky", work_identity: null, budget: RABBIT_DEFAULT_BUDGET_MICRO_USD });
    expect(await h.agents.list(owner)).toHaveLength(1);
  });
});
