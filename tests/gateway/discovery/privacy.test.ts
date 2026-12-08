import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft, InterviewResultsSchema } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

const draft = { ...defaultInterviewDraft(["Finance"]), title: "Pay suppliers", goals: ["g"], topics: [{ id: "t", title: "T", required: true, questions: ["Where does it arrive?"] }] };

describe("privacy, people and roles, name reveals, erase and withdraw (B1)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;
  let iid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    runtime = await startDiscovery({
      kysely: handle.db, ownerId: "owner_1", hostLabel: "Hamed's computer", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0,
      analysis: { analyzeSession: async () => ({ findings: [{ statement: "Invoices wait for the buyer", kind: "wait", importance: "key", evidence: [{ quote: "wait for the buyer" }] }] }) },
    });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance"], weeks: 4 })).programme.id;
    iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  const call = async (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery${path}`, init));
  async function share(member: string) {
    const actor = `member:${member}` as const;
    let s = await (await call(`/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor, body: { mode: "text", consent: { decision: "agreed", policyVersion: "2026-12-08" } } })).json();
    s = await (await call(`/sessions/${s.id}/answers`, { method: "POST", actor, body: { baseRevision: s.revision, text: "Invoices wait for the buyer" } })).json();
    await call(`/sessions/${s.id}/share`, { method: "POST", actor, body: { baseRevision: s.revision, showName: false, keepAudio: false } });
  }
  const results = async () => InterviewResultsSchema.parse(await (await call(`/programmes/${pid}/interviews/${iid}/results`)).json());
  const participants = async () => (await (await call(`/programmes/${pid}/participants`)).json()).items as Array<{ id: string; displayName: string; labelsRevision: number; shared: number }>;
  async function label(id: string, roleLabel: string, rev: number) {
    return call(`/programmes/${pid}/participants/${id}`, { method: "PATCH", body: { baseRevision: rev, roleLabel, teamLabel: "Finance" } });
  }

  it("keeps privacy settings revision-checked with review-before-share locked on", async () => {
    const overview = await (await call("/privacy")).json();
    expect(overview.settings).toMatchObject({ revision: 1, reviewBeforeShare: true, hideNamesByDefault: true });
    const { revision: _r, ...settings } = overview.settings;
    const saved = await call("/settings", { method: "PUT", body: { baseRevision: 1, settings: { ...settings, retention: { audioDays: 14, screenshotDays: 90 } } } });
    expect((await saved.json()).retention.audioDays).toBe(14);
    expect((await call("/settings", { method: "PUT", body: { baseRevision: 1, settings } })).status).toBe(409);
    expect((await call("/settings", { method: "PUT", body: { baseRevision: 2, settings: { ...settings, reviewBeforeShare: false } } })).status).toBe(400);
    expect((await call("/privacy", { actor: "member" })).status).toBe(403);
  });

  it("recomputes attribution when a role label changes, falling back to the team below 3 people", async () => {
    for (const m of ["a", "b", "c"]) await share(m);
    await runtime.analysis!.drain();
    let people = await participants();
    for (const p of people) expect((await label(p.id, "AP clerk", p.labelsRevision)).status).toBe(200);
    expect((await results()).findings[0]!.evidence.map((e) => e.attribution)).toEqual(["AP clerk, Finance", "AP clerk, Finance", "AP clerk, Finance"]);
    people = await participants();
    expect((await label(people[0]!.id, "Controller", people[0]!.labelsRevision)).status).toBe(200);
    expect((await label(people[1]!.id, "Stale", people[1]!.labelsRevision - 1 || 99)).status).toBe(409);
    const labels = (await results()).findings[0]!.evidence.map((e) => e.attribution).sort();
    expect(labels).toEqual(["someone in Finance", "someone in Finance", "someone in Finance"]);
  });

  it("asks to show a name; the person decides once; the organiser sees counts and, if yes, the name", async () => {
    for (const m of ["a", "b"]) await share(m);
    await runtime.analysis!.drain();
    const finding = (await results()).findings[0]!;
    expect((await call(`/programmes/${pid}/findings/${finding.id}/name-requests`, { method: "POST", body: { reason: "x".repeat(301) } })).status).toBe(400);
    const asked = await (await call(`/programmes/${pid}/findings/${finding.id}/name-requests`, { method: "POST", body: { reason: "To follow up on the CFO rule" } })).json();
    expect(asked.asked).toBe(2);
    const [mine] = (await (await call("/me/name-requests", { actor: "member:a" })).json()).items;
    expect(mine).toMatchObject({ status: "asked", reason: "To follow up on the CFO rule", statement: "Invoices wait for the buyer" });
    const twice = await Promise.all([0, 1].map(() => call(`/me/name-requests/${mine.id}`, { method: "POST", actor: "member:a", body: { decision: "revealed" } })));
    expect(twice.map((r) => r.status)).toEqual([200, 200]);
    const [other] = (await (await call("/me/name-requests", { actor: "member:b" })).json()).items;
    await call(`/me/name-requests/${other.id}`, { method: "POST", actor: "member:b", body: { decision: "declined" } });
    const summary = await (await call(`/programmes/${pid}/interviews/${iid}/name-requests`)).json();
    expect(summary.items).toEqual([{ findingId: finding.id, asked: 0, revealed: 1, declined: 1 }]);
    expect(JSON.stringify(summary)).not.toContain("CFO");
    const labels = (await results()).findings[0]!.evidence.map((e) => e.attribution);
    expect(labels).toContain("Member");
    expect(labels).toContain("a participant");
    expect((await call(`/me/name-requests/${mine.id}`, { method: "POST", actor: "member:b", body: { decision: "declined" } })).status).toBe(404);
  });

  it("erases a person's content with a typed confirmation, recounts findings, and keeps the consent record", async () => {
    for (const m of ["a", "b"]) await share(m);
    await runtime.analysis!.drain();
    expect((await results()).findings[0]!.mentionCount).toBe(2);
    const [first] = await participants();
    expect((await call(`/programmes/${pid}/participants/${first!.id}/erase`, { method: "POST", body: { confirm: "yes" } })).status).toBe(400);
    expect((await call(`/programmes/${pid}/participants/${first!.id}/erase`, { method: "POST", body: { confirm: "DELETE" } })).status).toBe(200);
    const after = await results();
    expect(after.shared).toBe(1);
    expect(after.findings[0]!.mentionCount).toBe(1);
    expect((await handle.db.selectFrom("discovery_consents").selectAll().execute()).length).toBe(2);
  });

  it("lets a person withdraw: a withdrawn consent row, their answers gone, findings recounted", async () => {
    for (const m of ["a", "b"]) await share(m);
    await runtime.analysis!.drain();
    expect((await call(`/programmes/${pid}/withdraw`, { method: "POST", actor: "member:a", body: { confirm: "DELETE" } })).status).toBe(200);
    expect((await results()).findings[0]!.mentionCount).toBe(1);
    const decisions = (await handle.db.selectFrom("discovery_consents").select("decision").execute()).map((r) => r.decision).sort();
    expect(decisions).toEqual(["agreed", "agreed", "withdrawn"]);
    expect((await (await call("/privacy")).json()).consents).toEqual({ agreed: 2, declined: 0, withdrawn: 1 });
  });
});
