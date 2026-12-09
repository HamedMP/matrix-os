import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MaturitySchema, PlaybookListSchema, ReadinessSchema } from "../../../packages/contracts/src/discovery/index.js";
import { PLAYBOOKS_CATALOGUE, READINESS_QUESTIONS } from "../../../packages/gateway/src/discovery/catalog/adoption-catalog.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

describe("readiness, maturity and playbooks (D3)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Ops"], weeks: 4 })).programme.id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });
  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery/programmes/${pid}${path}`, init));
  const best = Object.fromEntries(READINESS_QUESTIONS.map((q) => [q.id, [q.options.reduce((a, b) => (b.score > a.score ? b : a)).value]]));

  it("ships 12 questions and 11 playbooks in 5 categories (6 ported, 5 new)", () => {
    expect(READINESS_QUESTIONS).toHaveLength(12);
    expect(PLAYBOOKS_CATALOGUE).toHaveLength(11);
    expect(new Set(PLAYBOOKS_CATALOGUE.map((p) => p.category)).size).toBe(5);
    expect(PLAYBOOKS_CATALOGUE.filter((p) => p.source === "ported")).toHaveLength(6);
    expect(PLAYBOOKS_CATALOGUE.map((p) => p.title)).toEqual(expect.arrayContaining(["Write an AI use policy", "Run a two-week pilot", "Bring the team along", "Score your opportunities"]));
  });

  it("shows no maturity before any answer, saves and finishes later with revision checks, and records history", async () => {
    expect(MaturitySchema.parse(await (await call("/maturity")).json())).toMatchObject({ scores: null, overall: null, level: null });
    const saved = ReadinessSchema.parse(await (await call("/readiness", { method: "PUT", body: { baseRevision: 1, answers: { q17: best.q17 } } })).json());
    expect(saved.finishedAt).toBeNull();
    expect((await call("/readiness", { method: "PUT", body: { baseRevision: 1, answers: {} } })).status).toBe(409);
    expect((await call("/readiness", { method: "PUT", body: { baseRevision: saved.revision, answers: { q17: ["nope"] } } })).status).toBe(400);
    const finished = ReadinessSchema.parse(await (await call("/readiness", { method: "PUT", body: { baseRevision: saved.revision, answers: best, finish: true } })).json());
    expect(finished.finishedAt).not.toBeNull();
    const maturity = MaturitySchema.parse(await (await call("/maturity")).json());
    expect(maturity.level).toBe(5);
    expect(maturity.history).toHaveLength(1);
    expect(maturity.signals).toEqual([]);
  });

  it("caps Governance at 2 without a published AI policy", async () => {
    await call("/readiness", { method: "PUT", body: { baseRevision: 1, answers: { ...best, ai_policy: ["none"] } } });
    const maturity = MaturitySchema.parse(await (await call("/maturity")).json());
    expect(maturity.scores!.governance).toBeLessThanOrEqual(2);
    expect(maturity.nextActions[0]).toMatch(/^Governance/);
  });

  it("turns 'Not sure' into optional topics on a draft interview (creating one if needed)", async () => {
    await call("/readiness", { method: "PUT", body: { baseRevision: 1, answers: { q17: "not_sure", q5: "not_sure" } } });
    const drafts = (await runtime.interviews!.list(pid)).filter((i) => i.status === "draft");
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.draft.title).toBe("Readiness follow-ups");
    expect(drafts[0]!.draft.topics.map((t) => t.required)).toEqual([false, false]);
    await call("/readiness", { method: "PUT", body: { baseRevision: 2, answers: { q17: "not_sure", q5: "not_sure", q1: "not_sure" } } });
    expect((await runtime.interviews!.list(pid))[0]!.draft.topics).toHaveLength(3);
  });

  it("persists playbook checklist progress idempotently and recommends by the weakest areas", async () => {
    const id = PLAYBOOKS_CATALOGUE[0]!.id;
    for (let i = 0; i < 2; i++) expect((await call(`/playbooks/${id}/progress`, { method: "PUT", body: { itemKey: "0:0", done: true } })).status).toBe(200);
    expect((await call(`/playbooks/${id}/progress`, { method: "PUT", body: { itemKey: "9:9", done: true } })).status).toBe(400);
    const list = PlaybookListSchema.parse(await (await call("/playbooks")).json());
    expect(list.items.find((p) => p.id === id)!.done).toEqual(["0:0"]);
    expect(list.items.some((p) => p.recommended)).toBe(true);
    await call(`/playbooks/${id}/progress`, { method: "PUT", body: { itemKey: "0:0", done: false } });
    expect(PlaybookListSchema.parse(await (await call("/playbooks")).json()).items.find((p) => p.id === id)!.done).toEqual([]);
  });
});
