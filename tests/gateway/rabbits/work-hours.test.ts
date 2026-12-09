import { afterEach, describe, expect, it } from "vitest";
import {
  HatchCommitResponseSchema, HatchDraftResponseSchema, MATRIX_RABBIT_ID, RabbitConflictBodySchema,
  RabbitProfileResponseSchema, RabbitRelationshipListResponseSchema,
} from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
type RequestOptions = Parameters<Harness["request"]>[1];
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

function send(h: Harness, method: string, path: string, body: unknown, options?: RequestOptions) {
  const headers = new Headers(options?.headers);
  headers.set("content-type", "application/json");
  return h.request(path, { ...options, method, body: JSON.stringify(body), headers });
}
const getProfile = async (h: Harness, rabbitId: string) =>
  RabbitProfileResponseSchema.parse(await (await h.request(`/api/rabbits/${rabbitId}/profile`)).json()).profile;
const edges = async (h: Harness) =>
  RabbitRelationshipListResponseSchema.parse(await (await h.request("/api/rabbits/relationships")).json()).relationships;
const reportsToEdges = async (h: Harness, rabbitId: string) =>
  (await edges(h)).filter((edge) => edge.kind === "reports_to" && edge.from.ref === rabbitId).map((edge) => edge.to);
const rabbit = (ref: string) => ({ kind: "rabbit" as const, ref });

const weekdays = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz: "Europe/Stockholm" };
const sam = { kind: "person" as const, ref: "Sam in design" };

async function hatch(h: Harness, payload: Record<string, unknown>, key = "one") {
  const created = await send(h, "POST", "/api/rabbits/drafts", { clientRequestId: `req_draft_${key}`, payload: { purpose: "Help with customer requests", ...payload } });
  expect(created.status).toBe(201);
  const { draft } = HatchDraftResponseSchema.parse(await created.json());
  const response = await send(h, "POST", `/api/rabbits/drafts/${draft.draftId}/hatch`, { baseRevision: draft.revision, clientRequestId: `req_hatch_${key}` });
  return { draft, response };
}

describe("Hatch step 4: Works and Reports to", () => {
  it("hatches a rabbit with its working hours and exactly one reports-to link to a person", async () => {
    harness = await createRabbitHarness();
    const { response } = await hatch(harness, { workHours: weekdays, reportsTo: sam });
    expect(response.status).toBe(201);
    const { rabbitId } = HatchCommitResponseSchema.parse(await response.json());
    expect(await getProfile(harness, rabbitId)).toMatchObject({ workHours: weekdays, reportsTo: sam });
    expect(await edges(harness)).toMatchObject([{ from: rabbit(rabbitId), to: sam, kind: "reports_to" }]);
  });

  it("hatches a rabbit that reports to another rabbit", async () => {
    harness = await createRabbitHarness();
    const lead = await harness.createAgent(OWNER, "Scout", 1);
    const { response } = await hatch(harness, { reportsTo: rabbit(lead.id) });
    expect(response.status).toBe(201);
    const { rabbitId } = HatchCommitResponseSchema.parse(await response.json());
    expect(await getProfile(harness, rabbitId)).toMatchObject({ workHours: null, reportsTo: rabbit(lead.id) });
    expect(await reportsToEdges(harness, rabbitId)).toEqual([rabbit(lead.id)]);
  });

  it("hatches with no limit and no manager when the draft has neither", async () => {
    harness = await createRabbitHarness();
    const { response } = await hatch(harness, {});
    const { rabbitId } = HatchCommitResponseSchema.parse(await response.json());
    expect(await getProfile(harness, rabbitId)).toMatchObject({ workHours: null, reportsTo: null });
    expect(await edges(harness)).toEqual([]);
  });

  it("refuses a manager that is not one of the owner's live rabbits before anything is written", async () => {
    harness = await createRabbitHarness();
    const { draft, response } = await hatch(harness, { workHours: weekdays, reportsTo: rabbit("bot_ffffffffffffffff") });
    expect(response.status).toBe(400);
    // No claim, no agent, no link: the owner can fix the draft and hatch again.
    const kept = HatchDraftResponseSchema.parse(await (await harness.request(`/api/rabbits/drafts/${draft.draftId}`)).json()).draft;
    expect(kept).toMatchObject({ revision: draft.revision, hatchedRabbitId: null });
    expect(kept.hatchRequestId ?? null).toBeNull();
    expect(await harness.agents.list({ type: "personal", ownerId: OWNER })).toEqual([]);
    expect(await edges(harness)).toEqual([]);
    const fixed = await send(harness, "PATCH", `/api/rabbits/drafts/${draft.draftId}`, { baseRevision: draft.revision, payload: { reportsTo: sam } });
    expect(fixed.status).toBe(200);
    const retry = await send(harness, "POST", `/api/rabbits/drafts/${draft.draftId}/hatch`, { baseRevision: draft.revision + 1, clientRequestId: "req_hatch_fixed" });
    expect(retry.status).toBe(201);
  });
});

describe("editing working hours (PATCH)", () => {
  it("sets and clears them under the profile revision check", async () => {
    harness = await createRabbitHarness();
    const { id } = await harness.createAgent(OWNER, "Pixel", 1);
    const { revision, workHours } = await getProfile(harness, id);
    expect(workHours).toBeNull();
    const path = `/api/rabbits/${id}`;
    const saved = await send(harness, "PATCH", path, { baseRevision: revision, workHours: { ...weekdays, days: [5, 4, 3, 2, 1] } });
    expect(saved.status).toBe(200);
    expect(RabbitProfileResponseSchema.parse(await saved.json()).profile).toMatchObject({ workHours: weekdays, revision: revision + 1 });
    const stale = await send(harness, "PATCH", path, { baseRevision: revision, workHours: null });
    expect(stale.status).toBe(409);
    expect(RabbitConflictBodySchema.parse(await stale.json()).current).toMatchObject({ workHours: weekdays, revision: revision + 1 });
    const cleared = await send(harness, "PATCH", path, { baseRevision: revision + 1, workHours: null });
    expect(cleared.status).toBe(200);
    expect(await getProfile(harness, id)).toMatchObject({ workHours: null, revision: revision + 2 });
  });

  it("lets a write token set them, and refuses them on The rabbit", async () => {
    harness = await createRabbitHarness();
    const { id } = await harness.createAgent(OWNER, "Pixel", 1);
    const { revision } = await getProfile(harness, id);
    expect((await send(harness, "PATCH", `/api/rabbits/${id}`, { baseRevision: revision, workHours: weekdays }, { scopes: "rabbits.write" })).status).toBe(200);
    expect((await send(harness, "PATCH", `/api/rabbits/${id}`, { baseRevision: revision + 1, workHours: null }, { scopes: "rabbits.read" })).status).toBe(403);
    const builtIn = await getProfile(harness, MATRIX_RABBIT_ID);
    for (const change of [{ workHours: weekdays }, { reportsTo: sam }]) {
      expect((await send(harness, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: builtIn.revision, ...change })).status).toBe(403);
    }
    expect(await getProfile(harness, MATRIX_RABBIT_ID)).toMatchObject({ workHours: null, reportsTo: null, revision: builtIn.revision });
  });
});

describe("editing who a rabbit reports to (PATCH)", () => {
  async function pair() {
    const h = harness = await createRabbitHarness();
    const pixel = await h.createAgent(OWNER, "Pixel", 1);
    const scout = await h.createAgent(OWNER, "Scout", 2);
    return { h, pixel: pixel.id, scout: scout.id, revision: (await getProfile(h, pixel.id)).revision };
  }

  it("replaces the single reports-to link in the same commit as the revision, and leaves other links alone", async () => {
    const { h, pixel, scout, revision } = await pair();
    const path = `/api/rabbits/${pixel}`;
    expect((await send(h, "POST", "/api/rabbits/relationships", { from: rabbit(pixel), to: rabbit(scout), kind: "works_with" })).status).toBe(201);
    const first = await send(h, "PATCH", path, { baseRevision: revision, reportsTo: sam });
    expect(first.status).toBe(200);
    expect(RabbitProfileResponseSchema.parse(await first.json()).profile).toMatchObject({ reportsTo: sam, revision: revision + 1 });
    expect(await reportsToEdges(h, pixel)).toEqual([sam]);

    const swapped = await send(h, "PATCH", path, { baseRevision: revision + 1, reportsTo: rabbit(scout), workHours: weekdays });
    expect(swapped.status).toBe(200);
    expect(await getProfile(h, pixel)).toMatchObject({ reportsTo: rabbit(scout), workHours: weekdays, revision: revision + 2 });
    expect(await reportsToEdges(h, pixel)).toEqual([rabbit(scout)]);

    // A stale edit changes neither the profile nor the link.
    const stale = await send(h, "PATCH", path, { baseRevision: revision, reportsTo: null, workHours: null });
    expect(stale.status).toBe(409);
    expect(RabbitConflictBodySchema.parse(await stale.json()).current).toMatchObject({ reportsTo: rabbit(scout), workHours: weekdays, revision: revision + 2 });
    expect(await reportsToEdges(h, pixel)).toEqual([rabbit(scout)]);

    const cleared = await send(h, "PATCH", path, { baseRevision: revision + 2, reportsTo: null });
    expect(cleared.status).toBe(200);
    expect(await getProfile(h, pixel)).toMatchObject({ reportsTo: null, workHours: weekdays, revision: revision + 3 });
    expect((await edges(h)).map((edge) => edge.kind)).toEqual(["works_with"]);
  });

  it("also replaces reports-to links added from the relationship graph", async () => {
    const { h, pixel, scout, revision } = await pair();
    for (const to of [rabbit(scout), sam]) {
      expect((await send(h, "POST", "/api/rabbits/relationships", { from: rabbit(pixel), to, kind: "reports_to" })).status).toBe(201);
    }
    expect([rabbit(scout), sam]).toContainEqual((await getProfile(h, pixel)).reportsTo);
    expect((await send(h, "PATCH", `/api/rabbits/${pixel}`, { baseRevision: revision, reportsTo: { kind: "person", ref: "Ada" } })).status).toBe(200);
    expect(await reportsToEdges(h, pixel)).toEqual([{ kind: "person", ref: "Ada" }]);
  });

  it("refuses a manager that would close a reporting loop, and writes nothing", async () => {
    const { h, pixel, scout, revision } = await pair();
    expect((await send(h, "PATCH", `/api/rabbits/${pixel}`, { baseRevision: revision, reportsTo: rabbit(scout) })).status).toBe(200);
    const scoutBefore = await getProfile(h, scout);
    const loop = await send(h, "PATCH", `/api/rabbits/${scout}`, { baseRevision: scoutBefore.revision, reportsTo: rabbit(pixel), workHours: weekdays });
    expect(loop.status).toBe(400);
    expect(await getProfile(h, scout)).toMatchObject({ reportsTo: null, workHours: null, revision: scoutBefore.revision });
    expect(await reportsToEdges(h, scout)).toEqual([]);
    expect(await reportsToEdges(h, pixel)).toEqual([rabbit(scout)]);
  });

  it("refuses the rabbit itself and a rabbit that is not live, and writes nothing", async () => {
    const { h, pixel, revision } = await pair();
    for (const ref of [pixel, "bot_ffffffffffffffff"]) {
      expect((await send(h, "PATCH", `/api/rabbits/${pixel}`, { baseRevision: revision, reportsTo: rabbit(ref) })).status).toBe(400);
    }
    expect(await getProfile(h, pixel)).toMatchObject({ reportsTo: null, revision });
    expect(await edges(h)).toEqual([]);
  });

  it("reads as no manager once the rabbit it reported to is retired", async () => {
    const { h, pixel, scout, revision } = await pair();
    expect((await send(h, "PATCH", `/api/rabbits/${pixel}`, { baseRevision: revision, reportsTo: rabbit(scout) })).status).toBe(200);
    const lead = await getProfile(h, scout);
    expect((await send(h, "POST", `/api/rabbits/${scout}/archive`, { baseRevision: lead.revision })).status).toBe(200);
    expect((await getProfile(h, pixel)).reportsTo).toBeNull();
  });
});
