import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { countPatternMatches, PatternListSchema, ProjectListSchema } from "../../../packages/contracts/src/discovery/index.js";
import { AUTOMATION_PATTERNS } from "../../../packages/gateway/src/discovery/catalog/automation-patterns.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

describe("projects board and automations library (D2)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0 });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance"], weeks: 4 })).programme.id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });
  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery${path}`, init));

  it("ports the 11 finna patterns with unique ids and reports the count from the catalogue", async () => {
    expect(AUTOMATION_PATTERNS).toHaveLength(11);
    expect(new Set(AUTOMATION_PATTERNS.map((p) => p.id)).size).toBe(11);
    expect(AUTOMATION_PATTERNS.every((p) => p.source === "ported" && p.sequence.length > 0)).toBe(true);
    const library = PatternListSchema.parse(await (await call("/catalog/automations")).json());
    expect(library.total).toBe(library.items.length);
  });

  it("matches patterns on whole words, case-insensitively", () => {
    expect(countPatternMatches({ matchTerms: ["invoice"] }, ["Supplier INVOICE coding", "invoices pile up", "no match"])).toBe(1);
    expect(countPatternMatches({ matchTerms: [] }, ["anything"])).toBe(0);
    expect(countPatternMatches({ matchTerms: ["a.b"] }, ["axb"])).toBe(0);
  });

  it("puts an idea on the board when it becomes a project, and lets one of two concurrent moves win", async () => {
    const idea = await (await call(`/programmes/${pid}/ideas`, { method: "POST", body: { title: "Invoice coding", problem: "", teams: ["Finance"], impact: 3, effort: 1, hoursPerWeek: 5, valuePerYear: null, setupCost: null, risks: [], assumption: "", findingIds: [] } })).json();
    expect(ProjectListSchema.parse(await (await call(`/programmes/${pid}/projects`)).json()).items).toEqual([]);
    await call(`/programmes/${pid}/ideas/${idea.id}/status`, { method: "POST", body: { baseRevision: 1, status: "project" } });
    const [card] = ProjectListSchema.parse(await (await call(`/programmes/${pid}/projects`)).json()).items;
    expect(card).toMatchObject({ ideaId: idea.id, stage: "discovery", revision: 1, title: "Invoice coding" });
    const moves = await Promise.all(["evaluation", "pilot"].map((stage) => call(`/programmes/${pid}/projects/${idea.id}/move`, { method: "POST", body: { baseRevision: 1, stage } })));
    expect(moves.map((m) => m.status).sort()).toEqual([200, 409]);
    expect((await call(`/programmes/${pid}/projects/${idea.id}/move`, { method: "POST", actor: "member", body: { baseRevision: 2, stage: "pilot" } })).status).toBe(403);
  });
});
