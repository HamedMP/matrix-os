import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft, IdeaSchema } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

const idea = (title: string, impact: number, effort: number) => ({ title, problem: "Manual", teams: ["Finance"], impact, effort, hoursPerWeek: 4, valuePerYear: 12000, setupCost: 3000, risks: [{ risk: "Wrong coding", mitigation: "Draft-only first" }], assumption: "AP agrees", findingIds: [] });

describe("opportunities and ideas (D1)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0,
      analysis: { analyzeSession: async () => ({ findings: [{ statement: "Invoices wait for the buyer", kind: "wait", importance: "key", evidence: [{ quote: "wait for the buyer" }] }] }) } });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance"], weeks: 4 })).programme.id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });
  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery/programmes/${pid}${path}`, init));

  it("lists ideas ranked, and feeds home's opportunities with quick wins", async () => {
    await call("/ideas", { method: "POST", body: idea("Slow one", 1, 3) });
    await call("/ideas", { method: "POST", body: idea("Quick win", 3, 1) });
    const list = (await (await call("/ideas")).json()).items;
    expect(list.map((i: { input: { title: string } }) => i.input.title)).toEqual(["Quick win", "Slow one"]);
    const overview = await (await call("/overview")).json();
    expect(overview.stats[4]).toMatchObject({ value: 2, detail: "1 quick win" });
    expect(overview.topOpportunities.map((o: { title: string; impact: string }) => [o.title, o.impact])).toEqual([["Quick win", "high"], ["Slow one", "low"]]);
    expect((await call("/ideas", { method: "POST", actor: "member", body: idea("x", 1, 1) })).status).toBe(403);
  });

  it("revision-checks status changes; of two concurrent moves one wins; decline needs a reason", async () => {
    const created = IdeaSchema.parse(await (await call("/ideas", { method: "POST", body: idea("A", 2, 2) })).json());
    const moves = await Promise.all(["in_review", "project"].map((status) => call(`/ideas/${created.id}/status`, { method: "POST", body: { baseRevision: 1, status } })));
    expect(moves.map((m) => m.status).sort()).toEqual([200, 409]);
    expect((await call(`/ideas/${created.id}/status`, { method: "POST", body: { baseRevision: 2, status: "declined" } })).status).toBe(400);
    const declined = await (await call(`/ideas/${created.id}/status`, { method: "POST", body: { baseRevision: 2, status: "declined", reason: "Out of scope this quarter" } })).json();
    expect(declined).toMatchObject({ status: "declined", declineReason: "Out of scope this quarter" });
    expect((await (await call("/overview")).json()).stats[4].value).toBe(0);
  });

  it("turns a finding into an idea and counts the shared interviews behind it", async () => {
    const iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", { ...defaultInterviewDraft(["Finance"]), title: "T", goals: ["g"], topics: [{ id: "t", title: "T", required: true, questions: ["Q?"] }] })).id, 1)).id;
    for (const m of ["a", "b"]) {
      const actor = `member:${m}` as const;
      let s = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor, body: { mode: "text", consent: { decision: "agreed", policyVersion: "2026-12-08" } } }))).json();
      s = await (await app.request(req(`/api/discovery/sessions/${s.id}/answers`, { method: "POST", actor, body: { baseRevision: s.revision, text: "They wait for the buyer" } }))).json();
      await app.request(req(`/api/discovery/sessions/${s.id}/share`, { method: "POST", actor, body: { baseRevision: s.revision, showName: false, keepAudio: false } }));
    }
    await runtime.analysis!.drain();
    const finding = (await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/results`))).json()).findings[0];
    const made = IdeaSchema.parse(await (await call("/ideas", { method: "POST", body: { findingId: finding.id } })).json());
    expect(made.input).toMatchObject({ title: "Invoices wait for the buyer", impact: 3, findingIds: [finding.id] });
    expect(made.sources.interviews).toBe(2);
    expect((await call("/ideas", { method: "POST", body: { ...idea("bad", 1, 1), findingIds: ["dfn_aaaaaaaaaaaaaaaaaaaaaaaaaa"] } })).status).toBe(400);
  });
});
