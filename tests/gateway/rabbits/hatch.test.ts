import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import {
  HatchCommitResponseSchema, HatchDraftListResponseSchema, HatchDraftResponseSchema, RABBIT_DEFAULT_BUDGET_MICRO_USD, RABBIT_DRAFT_CAP, RabbitListResponseSchema, RabbitProfileResponseSchema,
} from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OTHER, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

const send = (h: Harness, method: string, path: string, body: unknown, user?: string) =>
  h.request(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" }, ...(user ? { user } : {}) });
async function draft(h: Harness, clientRequestId = "req_draft_1", payload: unknown = {}, source = "blank") {
  const response = await send(h, "POST", "/api/rabbits/drafts", { clientRequestId, source, payload });
  return { status: response.status, draft: HatchDraftResponseSchema.parse(await response.json()).draft };
}
const fullPayload = {
  name: "Pixel", purpose: "Keep the landing page polished", career: "Frontend engineer", aspirations: ["Ship the landing page"],
  traitChips: ["Tidy", "Curious"], sliders: { careful_bold: 25, concise_thorough: 75, asks_does: 40, formal_casual: 80 },
  look: { colour: "coral", ears: "up", eyes: "pill", accessory: "beret" }, autonomy: "act_report", dailyBudgetMicroUsd: 5_000_000,
};

describe("hatch drafts (FR-6)", () => {
  it("creates once per clientRequestId and merges autosaved steps by revision", async () => {
    harness = await createRabbitHarness();
    const first = await draft(harness);
    expect(first.status).toBe(201);
    const again = await draft(harness);
    expect([again.status, again.draft.draftId]).toEqual([200, first.draft.draftId]);
    const saved = HatchDraftResponseSchema.parse(await (await send(harness, "PATCH", `/api/rabbits/drafts/${first.draft.draftId}`,
      { baseRevision: 1, step: "personality", payload: { purpose: "Keep the landing page polished" } })).json()).draft;
    const merged = HatchDraftResponseSchema.parse(await (await send(harness, "PATCH", `/api/rabbits/drafts/${first.draft.draftId}`,
      { baseRevision: saved.revision, payload: { traitChips: ["Tidy"] } })).json()).draft;
    expect(merged).toMatchObject({ step: "personality", revision: 3, payload: { purpose: "Keep the landing page polished", traitChips: ["Tidy"] } });
    expect((await send(harness, "PATCH", `/api/rabbits/drafts/${first.draft.draftId}`, { baseRevision: 1, step: "skills" })).status).toBe(409);
    expect((await harness.request(`/api/rabbits/drafts/${first.draft.draftId}`, { user: OTHER })).status).toBe(404);
  });

  it("caps live drafts at 10 across every source", async () => {
    harness = await createRabbitHarness();
    const sources = ["blank", "template", "chat", "onboarding", "discovery", "import", "growth"];
    for (let index = 0; index < RABBIT_DRAFT_CAP; index += 1) expect((await draft(harness, `req_cap_${index}`, {}, sources[index % sources.length])).status).toBe(201);
    const over = await send(harness, "POST", "/api/rabbits/drafts", { clientRequestId: "req_cap_overflow", source: "onboarding" });
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ code: "capacity", message: expect.any(String) });
  });

  it("sweeps expired drafts only", async () => {
    harness = await createRabbitHarness();
    const old = await draft(harness, "req_old");
    const fresh = await draft(harness, "req_fresh");
    await sql`UPDATE rabbit_hatch_drafts SET expires_at = now() - interval '1 second' WHERE draft_id = ${old.draft.draftId}`.execute(harness.db);
    const { HatchDraftRepository } = await import("../../../packages/gateway/src/rabbits/drafts.js");
    expect(await new HatchDraftRepository(harness.db as never, async () => undefined).sweep()).toBe(1);
    expect((await harness.request(`/api/rabbits/drafts/${fresh.draft.draftId}`)).status).toBe(200);
    expect((await harness.request(`/api/rabbits/drafts/${old.draft.draftId}`)).status).toBe(404);
  });

  it("refuses a stale discard, so a draft saved since is never erased", async () => {
    harness = await createRabbitHarness();
    const { draft: created } = await draft(harness, "req_stale_discard");
    const path = `/api/rabbits/drafts/${created.draftId}`;
    const saved = HatchDraftResponseSchema.parse(await (await send(harness, "PATCH", path, { baseRevision: created.revision, payload: { purpose: "Watch CI" } })).json()).draft;
    // Another window still holds revision 1 and starts over: the newer save survives.
    const stale = await send(harness, "DELETE", path, { baseRevision: created.revision });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ code: "conflict", message: expect.any(String) });
    expect((await send(harness, "DELETE", path, {})).status).toBe(400);
    expect((await harness.request(path, { method: "DELETE" })).status).toBe(400);
    expect(HatchDraftResponseSchema.parse(await (await harness.request(path)).json()).draft).toMatchObject({ revision: saved.revision, payload: { purpose: "Watch CI" } });
    // A claimed draft stays put at the right revision until its claim is older than two minutes.
    await sql`UPDATE rabbit_hatch_drafts SET hatch_request_id = 'req_hatch_held' WHERE draft_id = ${created.draftId}`.execute(harness.db);
    expect((await send(harness, "DELETE", path, { baseRevision: saved.revision })).status).toBe(409);
    await sql`UPDATE rabbit_hatch_drafts SET updated_at = now() - interval '3 minutes' WHERE draft_id = ${created.draftId}`.execute(harness.db);
    expect((await send(harness, "DELETE", path, { baseRevision: saved.revision - 1 })).status).toBe(409);
    const discarded = await send(harness, "DELETE", path, { baseRevision: saved.revision });
    expect([discarded.status, await discarded.json()]).toEqual([200, { discarded: true }]);
    expect((await harness.request(path)).status).toBe(404);
    expect((await send(harness, "DELETE", path, { baseRevision: saved.revision })).status).toBe(404);
  });

  it("records the template on a template draft, so its unfinished draft can be found again", async () => {
    harness = await createRabbitHarness();
    const fromTemplate = async (clientRequestId: string, templateId: string) => {
      const response = await send(harness!, "POST", "/api/rabbits/drafts", { clientRequestId, source: "template", templateId });
      return { status: response.status, draft: HatchDraftResponseSchema.parse(await response.json()).draft };
    };
    const list = async (query = "", user?: string) =>
      HatchDraftListResponseSchema.parse(await (await harness!.request(`/api/rabbits/drafts${query}`, user ? { user } : {})).json()).drafts;
    const { draft: reviewer } = await fromTemplate("req_tpl_reviewer", "pr-reviewer");
    expect(reviewer).toMatchObject({ source: "template", templateId: "pr-reviewer", payload: { name: "PR Reviewer" } });
    const { draft: brief } = await fromTemplate("req_tpl_brief", "daily-brief");
    const { draft: blank } = await draft(harness, "req_tpl_blank");
    const { draft: untitled } = await draft(harness, "req_tpl_untitled", {}, "template");
    expect([blank.templateId, untitled.templateId]).toEqual([null, null]);
    // The same create request answers with the same draft and template.
    expect(await fromTemplate("req_tpl_reviewer", "pr-reviewer")).toMatchObject({ status: 200, draft: { draftId: reviewer.draftId, templateId: "pr-reviewer" } });
    // Every unfinished draft says where it came from; the filter narrows to one template.
    expect(Object.fromEntries((await list()).map((entry) => [entry.draftId, entry.templateId ?? null]))).toEqual({
      [reviewer.draftId]: "pr-reviewer", [brief.draftId]: "daily-brief", [blank.draftId]: null, [untitled.draftId]: null });
    expect((await list("?templateId=pr-reviewer")).map((entry) => entry.draftId)).toEqual([reviewer.draftId]);
    expect(await list("?templateId=chores")).toEqual([]);
    expect(await list("?templateId=pr-reviewer", OTHER)).toEqual([]);
    expect((await harness.request("/api/rabbits/drafts?templateId=Not%20A%20Template")).status).toBe(400);
    expect((await harness.request("/api/rabbits/drafts?templateId=")).status).toBe(400);
    // The template stays through autosaves, and a client never sets or changes it.
    const path = `/api/rabbits/drafts/${reviewer.draftId}`;
    const saved = HatchDraftResponseSchema.parse(await (await send(harness, "PATCH", path, { baseRevision: reviewer.revision, step: "personality", payload: { purpose: "Review every PR" } })).json()).draft;
    expect(saved).toMatchObject({ templateId: "pr-reviewer", revision: reviewer.revision + 1, payload: { name: "PR Reviewer", purpose: "Review every PR" } });
    expect((await send(harness, "PATCH", path, { baseRevision: saved.revision, payload: { templateId: "chores" } })).status).toBe(400);
    expect((await send(harness, "PATCH", path, { baseRevision: saved.revision, templateId: "chores" })).status).toBe(400);
    expect(HatchDraftResponseSchema.parse(await (await harness.request(path)).json()).draft.templateId).toBe("pr-reviewer");
    // A hatch that was interrupted (claimed, not hatched) is still found, with the request that holds it.
    await sql`UPDATE rabbit_hatch_drafts SET hatch_request_id = 'req_hatch_tpl' WHERE draft_id = ${reviewer.draftId}`.execute(harness.db);
    expect(await list("?templateId=pr-reviewer")).toMatchObject([{ draftId: reviewer.draftId, hatchRequestId: "req_hatch_tpl", hatchedRabbitId: null, revision: saved.revision }]);
    // Once hatched, it is no longer an unfinished draft for that template.
    expect((await send(harness, "POST", `/api/rabbits/drafts/${brief.draftId}/hatch`, { baseRevision: brief.revision, clientRequestId: "req_hatch_brief" })).status).toBe(201);
    expect(await list("?templateId=daily-brief")).toEqual([]);
    expect(HatchDraftResponseSchema.parse(await (await harness.request(`/api/rabbits/drafts/${brief.draftId}`)).json()).draft.templateId).toBe("daily-brief");
  });

  it("rejects payloads that set authority or break the budget step, without details", async () => {
    harness = await createRabbitHarness();
    const { draft: created } = await draft(harness);
    for (const payload of [{ tools: ["shell"] }, { dailyBudgetMicroUsd: 1_234_567 }, { traitChips: ["a", "b", "c", "d", "e", "f"] }]) {
      const response = await send(harness, "PATCH", `/api/rabbits/drafts/${created.draftId}`, { baseRevision: created.revision, payload });
      expect(response.status, JSON.stringify(payload)).toBe(400);
    }
  });
});

describe("hatch commit (FR-11)", () => {
  it("hatches a rabbit with the draft's character and replays the same request", async () => {
    harness = await createRabbitHarness();
    const { draft: created } = await draft(harness, "req_d", fullPayload);
    const response = await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_1" });
    expect(response.status).toBe(201);
    const result = HatchCommitResponseSchema.parse(await response.json());
    const profile = RabbitProfileResponseSchema.parse(await (await harness.request(`/api/rabbits/${result.rabbitId}/profile`)).json()).profile;
    expect(profile).toMatchObject({ name: "Pixel", handle: "pixel", career: "Frontend engineer", purpose: "Keep the landing page polished",
      traitChips: ["Tidy", "Curious"], look: fullPayload.look, autonomy: "act_report", sliders: fullPayload.sliders });
    const agent = await harness.agents.get({ type: "personal", ownerId: OWNER }, result.rabbitId);
    expect(agent?.instructions).toContain('<owner-text kind="purpose">Keep the landing page polished</owner-text>');
    const replay = await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_1" });
    expect(HatchCommitResponseSchema.parse(await replay.json())).toEqual({ ...result, operation: "replayed" });
    const gallery = RabbitListResponseSchema.parse(await (await harness.request("/api/rabbits")).json()).rabbits;
    expect(gallery.filter((rabbit) => !rabbit.isMatrixRabbit).map((rabbit) => rabbit.name)).toEqual(["Pixel"]);
    expect((await send(harness, "PATCH", `/api/rabbits/drafts/${created.draftId}`, { baseRevision: created.revision + 1, step: "purpose" })).status).toBe(400);
  });

  it("needs a purpose, and a second request on a claimed draft conflicts", async () => {
    harness = await createRabbitHarness();
    const { draft: empty } = await draft(harness, "req_empty");
    expect((await send(harness, "POST", `/api/rabbits/drafts/${empty.draftId}/hatch`, { baseRevision: 1, clientRequestId: "req_h_empty" })).status).toBe(400);
    const { draft: created } = await draft(harness, "req_d2", fullPayload);
    const [a, b] = await Promise.all([
      send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_a" }),
      send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_b" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await harness.agents.list({ type: "personal", ownerId: OWNER })).length).toBe(1);
  });

  it("finishes the same rabbit after a crash between creating the bot and recording the hatch", async () => {
    let crashes = 1;
    harness = await createRabbitHarness({
      wrapHatcher: (inner) => ({
        async create(ownerId, input) {
          const result = await inner.create(ownerId, input);
          if (crashes-- > 0) throw new Error("gateway restarted");
          return result;
        },
      }),
    });
    const { draft: created } = await draft(harness, "req_crash", fullPayload);
    expect((await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_c" })).status).toBe(503);
    const retry = await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_c" });
    expect(retry.status).toBe(200);
    expect(HatchCommitResponseSchema.parse(await retry.json()).operation).toBe("replayed");
    const agents = await harness.agents.list({ type: "personal", ownerId: OWNER });
    expect(agents).toHaveLength(1);
    const profile = RabbitProfileResponseSchema.parse(await (await harness.request(`/api/rabbits/${agents[0]!.id}/profile`)).json()).profile;
    expect(profile.career).toBe("Frontend engineer");
    // The hatch records its instructions as the system's own character block (no adoption needed later).
    const { createHash } = await import("node:crypto");
    const agent = await harness.agents.get({ type: "personal", ownerId: OWNER }, agents[0]!.id);
    const row = await sql<{ hashes: string[] | null }>`SELECT character_block_hashes AS hashes FROM rabbit_profiles WHERE rabbit_id = ${agents[0]!.id}`.execute(harness.db);
    expect(row.rows[0]?.hashes).toEqual([createHash("sha256").update(agent!.instructions).digest("hex")]);
  });

  it("does not report a hatch whose rabbit was retired before the draft's settings were saved", async () => {
    const owner = { type: "personal" as const, ownerId: OWNER };
    let retire = true;
    harness = await createRabbitHarness({
      wrapHatcher: (inner) => ({
        async create(ownerId, input) {
          const result = await inner.create(ownerId, input);
          if (!retire) return result;
          retire = false;
          // The new bot shows in the gallery before the hatch saves its settings, and another window retires it there.
          await harness!.rabbits.service.reconcile(ownerId, true);
          const shown = RabbitProfileResponseSchema.parse(await (await harness!.request(`/api/rabbits/${result.agentId}/profile`)).json()).profile;
          expect((await send(harness!, "POST", `/api/rabbits/${result.agentId}/archive`, { baseRevision: shown.revision })).status).toBe(200);
          return result;
        },
      }),
    });
    const { draft: created } = await draft(harness, "req_retired", fullPayload);
    const path = `/api/rabbits/drafts/${created.draftId}`;
    const body = { baseRevision: created.revision, clientRequestId: "req_hatch_ret" };
    const refused = await send(harness, "POST", `${path}/hatch`, body);
    expect([refused.status, await refused.json()]).toEqual([409, { code: "conflict", message: expect.any(String) }]);
    // Nothing was recorded as hatched: the draft keeps its settings and stays held by the same request.
    const held = HatchDraftResponseSchema.parse(await (await harness.request(path)).json()).draft;
    expect(held).toMatchObject({ hatchedRabbitId: null, hatchRequestId: "req_hatch_ret", revision: created.revision, payload: { career: "Frontend engineer" } });
    const [agent] = await harness.agents.list(owner, true);
    expect(agent?.archived).toBe(true);
    const settings = async () => (await sql<{ career: string; purpose: string | null; autonomy: string; archived: boolean }>`
      SELECT career, purpose, autonomy, archived_at IS NOT NULL AS archived FROM rabbit_profiles WHERE rabbit_id = ${agent!.id}`.execute(harness!.db)).rows[0];
    expect(await settings()).toEqual({ career: "Assistant", purpose: null, autonomy: "ask_risky", archived: true });
    // While the rabbit stays retired a retry is refused too, and makes no second rabbit.
    expect((await send(harness, "POST", `${path}/hatch`, body)).status).toBe(409);
    expect(HatchDraftResponseSchema.parse(await (await harness.request(path)).json()).draft.hatchedRabbitId).toBeNull();
    // The owner restores the rabbit; the same request then finishes it with the draft's settings.
    expect((await send(harness, "POST", `/api/rabbits/${agent!.id}/unarchive`, {})).status).toBe(200);
    const finished = await send(harness, "POST", `${path}/hatch`, body);
    expect([finished.status, HatchCommitResponseSchema.parse(await finished.json())]).toEqual([200, { rabbitId: agent!.id, draftId: created.draftId, operation: "replayed" }]);
    expect(await settings()).toEqual({ career: "Frontend engineer", purpose: "Keep the landing page polished", autonomy: "act_report", archived: false });
    expect(HatchDraftResponseSchema.parse(await (await harness.request(path)).json()).draft.hatchedRabbitId).toBe(agent!.id);
    expect(await harness.agents.list(owner, true)).toHaveLength(1);
  });

  it("does not report a hatch whose bot was archived before it ever had a profile", async () => {
    const owner = { type: "personal" as const, ownerId: OWNER };
    harness = await createRabbitHarness({
      wrapHatcher: (inner) => ({
        async create(ownerId, input) {
          const result = await inner.create(ownerId, input);
          const agent = await harness!.agents.get(owner, result.agentId);
          if (agent && !agent.archived) await harness!.agents.update(owner, agent.id, { baseRevision: agent.revision, archived: true });
          return result;
        },
      }),
    });
    const { draft: created } = await draft(harness, "req_no_profile", fullPayload);
    const refused = await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_np" });
    expect(refused.status).toBe(409);
    expect(HatchDraftResponseSchema.parse(await (await harness.request(`/api/rabbits/drafts/${created.draftId}`)).json()).draft)
      .toMatchObject({ hatchedRabbitId: null, hatchRequestId: "req_hatch_np" });
  });

  it("locks a draft while it hatches, and frees it again when the hatcher refuses", async () => {
    const { RabbitHatchRefusedError } = await import("../../../packages/gateway/src/rabbits/hatch-service.js");
    let release: () => void = () => undefined;
    let refuse = false;
    harness = await createRabbitHarness({
      wrapHatcher: (inner) => ({
        async create(ownerId, input) {
          if (refuse) throw new RabbitHatchRefusedError("capacity");
          await new Promise<void>((resolve) => { release = resolve; });
          return inner.create(ownerId, input);
        },
      }),
    });
    const { draft: created } = await draft(harness, "req_lock", fullPayload);
    const hatching = send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, { baseRevision: created.revision, clientRequestId: "req_hatch_l" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await send(harness, "PATCH", `/api/rabbits/drafts/${created.draftId}`, { baseRevision: created.revision, payload: { purpose: "Something else" } })).status).toBe(409);
    expect((await send(harness, "DELETE", `/api/rabbits/drafts/${created.draftId}`, { baseRevision: created.revision })).status).toBe(409);
    release();
    expect((await hatching).status).toBe(201);

    refuse = true;
    const { draft: second } = await draft(harness, "req_refused", { ...fullPayload, name: "Scout" });
    expect((await send(harness, "POST", `/api/rabbits/drafts/${second.draftId}/hatch`, { baseRevision: second.revision, clientRequestId: "req_hatch_r" })).status).toBe(429);
    const edited = await send(harness, "PATCH", `/api/rabbits/drafts/${second.draftId}`, { baseRevision: second.revision, payload: { purpose: "Try again later" } });
    expect(edited.status).toBe(200);
  });

  it("keeps a token's hatch at the default autonomy and daily budget, and a duplicate long name within 80 characters", async () => {
    harness = await createRabbitHarness();
    const budgetOf = async (rabbitId: string) => Number((await sql<{ daily_budget_micro_usd: string | number | null }>`
      SELECT daily_budget_micro_usd FROM rabbit_profiles WHERE rabbit_id = ${rabbitId}`.execute(harness!.db)).rows[0]!.daily_budget_micro_usd);
    // The owner's own session keeps the budget it chose.
    const { draft: owned } = await draft(harness, "req_owner_budget", { ...fullPayload, name: "Owned", dailyBudgetMicroUsd: 50_000_000 });
    const ownerHatch = await send(harness, "POST", `/api/rabbits/drafts/${owned.draftId}/hatch`, { baseRevision: owned.revision, clientRequestId: "req_hatch_o" });
    expect(ownerHatch.status).toBe(201);
    expect(await budgetOf(HatchCommitResponseSchema.parse(await ownerHatch.json()).rabbitId)).toBe(50_000_000);
    const longName = "R".repeat(80);
    await harness.createAgent(OWNER, longName, 7);
    const { draft: created } = await draft(harness, "req_token", { ...fullPayload, name: longName, autonomy: "full", dailyBudgetMicroUsd: 50_000_000 });
    const hatched = await harness.request(`/api/rabbits/drafts/${created.draftId}/hatch`, { method: "POST",
      body: JSON.stringify({ baseRevision: created.revision, clientRequestId: "req_hatch_t" }), headers: { "content-type": "application/json", "x-test-scopes": "rabbits.write" } });
    expect(hatched.status).toBe(201);
    const { rabbitId } = HatchCommitResponseSchema.parse(await hatched.json());
    const profile = RabbitProfileResponseSchema.parse(await (await harness.request(`/api/rabbits/${rabbitId}/profile`)).json()).profile;
    expect(profile.autonomy).toBe("ask_risky");
    expect(await budgetOf(rabbitId)).toBe(RABBIT_DEFAULT_BUDGET_MICRO_USD);
    expect(profile.name.length).toBeLessThanOrEqual(80);
    expect(profile.name.endsWith(" 2")).toBe(true);
  });

  it("keeps the claim after an ambiguous failure, so the same request finishes one rabbit with its name", async () => {
    const { RabbitError } = await import("../../../packages/gateway/src/rabbits/errors.js");
    let fail = true;
    harness = await createRabbitHarness({ wrapHatcher: (inner) => ({ async create(ownerId, input) {
      const created = await inner.create(ownerId, input);
      if (fail) { fail = false; throw new RabbitError("unavailable"); }
      return created;
    } }) });
    const { draft: created } = await draft(harness, "req_ambiguous", { purpose: "Watch CI" });
    const body = { baseRevision: created.revision, clientRequestId: "req_hatch_amb" };
    expect((await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, body)).status).toBe(503);
    expect((await send(harness, "PATCH", `/api/rabbits/drafts/${created.draftId}`, { baseRevision: created.revision, payload: { purpose: "Other" } })).status).toBe(409);
    expect((await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`, body)).status).toBe(200);
    expect(await harness.agents.list({ type: "personal", ownerId: OWNER })).toHaveLength(1);
  });

  it("gives two concurrent hatches different default names", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    harness = await createRabbitHarness({ wrapHatcher: (inner) => ({ async create(ownerId, input) { await gate; return inner.create(ownerId, input); } }) });
    const a = (await draft(harness, "req_conc_a", { purpose: "Watch CI" })).draft;
    const b = (await draft(harness, "req_conc_b", { purpose: "Watch deploys" })).draft;
    const hatches = [
      send(harness, "POST", `/api/rabbits/drafts/${a.draftId}/hatch`, { baseRevision: a.revision, clientRequestId: "req_hatch_ca" }),
      send(harness, "POST", `/api/rabbits/drafts/${b.draftId}/hatch`, { baseRevision: b.revision, clientRequestId: "req_hatch_cb" }),
    ];
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    const ids = await Promise.all(hatches.map(async (response) => HatchCommitResponseSchema.parse(await (await response).json()).rabbitId));
    const names = await Promise.all(ids.map(async (id) => (await harness!.agents.get({ type: "personal", ownerId: OWNER }, id))?.name));
    expect(new Set(names).size).toBe(2);
  });

  it("picks a family name that no live rabbit uses", async () => {
    harness = await createRabbitHarness();
    await harness.createAgent(OWNER, "Pixel", 9);
    const { draft: created } = await draft(harness, "req_noname", { purpose: "Watch CI" });
    const result = HatchCommitResponseSchema.parse(await (await send(harness, "POST", `/api/rabbits/drafts/${created.draftId}/hatch`,
      { baseRevision: created.revision, clientRequestId: "req_hatch_n" })).json());
    expect((await harness.agents.get({ type: "personal", ownerId: OWNER }, result.rabbitId))?.name).toBe("Scout");
  });
});
