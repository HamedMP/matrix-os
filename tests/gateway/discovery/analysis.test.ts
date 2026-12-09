import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { defaultInterviewDraft, InterviewResultsSchema } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { AnalysisNeedsCreditError, type DiscoveryAnalysisPort } from "../../../packages/gateway/src/discovery/analysis-service.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

const draft = {
  ...defaultInterviewDraft(["Finance"]),
  title: "How we pay suppliers", goals: ["Map it"],
  topics: [
    { id: "receiving", title: "Receiving invoices", required: true, questions: ["Where does an invoice arrive first?"] },
    { id: "exceptions", title: "Exceptions", required: false, questions: ["What if there is no PO?", "Who decides?"] },
  ],
};

describe("interview analysis jobs and results (A6)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let clock: Date;
  let port: DiscoveryAnalysisPort | null;
  let pid: string;
  let iid: string;

  async function boot() {
    runtime = await startDiscovery({
      kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, now: () => clock, workerIntervalMs: 0,
      analysis: port ? { analyzeSession: (input) => port!.analyzeSession(input) } : null,
    });
    app = new Hono().route("/api/discovery", runtime.routes);
  }

  beforeEach(async () => {
    handle = await createTestDb();
    clock = new Date("2026-12-08T09:00:00.000Z");
    port = null;
    await boot();
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance"], weeks: 4 })).programme.id;
    iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", draft)).id, 1)).id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  async function shareInterview(actorId: string, answers: string[]) {
    const s = runtime as DiscoveryRuntime;
    const sessions = (s as unknown as { routes: Hono }).routes && app;
    void sessions;
    let session = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor: `member:${actorId}`, body: { mode: "text", consent: { decision: "agreed", policyVersion: "2026-12-08" } } }))).json();
    for (const text of answers) {
      session = await (await app.request(req(`/api/discovery/sessions/${session.id}/answers`, { method: "POST", actor: `member:${actorId}`, body: { baseRevision: session.revision, text } }))).json();
    }
    if (session.state !== "ended") session = await (await app.request(req(`/api/discovery/sessions/${session.id}/end`, { method: "POST", actor: `member:${actorId}`, body: { baseRevision: session.revision } }))).json();
    session = await (await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: `member:${actorId}`, body: { baseRevision: session.revision, showName: false, keepAudio: false } }))).json();
    return session;
  }
  const results = async () => InterviewResultsSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/results`))).json());

  it("queues analysis on Share and shows it waiting for Ledger when no analyst is connected", async () => {
    await shareInterview("jonas", ["By email to the AP inbox", "I email the buyer", "Maya decides"]);
    expect(await handle.db.selectFrom("discovery_jobs").select("status").execute()).toEqual([{ status: "queued" }]);
    await runtime.analysis!.drain();
    const r = await results();
    expect(r.analysis).toEqual({ status: "waiting_for_analyst", pending: 1, analysed: 0 });
    expect(r.findings).toEqual([]);
    expect(r.shared).toBe(1);
    expect(r.coverage.map((c) => [c.topicId, c.full, c.partial, c.notCovered])).toEqual([["receiving", 1, 0, 0], ["exceptions", 1, 0, 0]]);
  });

  it("stores findings with resolved evidence and attribution labels, dropping claims that point at nothing said", async () => {
    port = {
      analyzeSession: async ({ transcript }) => ({
        summary: "AP keys invoices by hand.",
        sentiment: "negative",
        findings: [
          { statement: "Missing POs wait for the buyer", kind: "wait", importance: "key", evidence: [{ quote: "I email the buyer" }] },
          { statement: "The ledger is slow", kind: "opinion", evidence: [{ quote: "nobody said this" }] },
          { statement: "Uses the interviewer's words", kind: "step", evidence: [{ segmentSeq: transcript.find((l) => l.speaker === "interviewer")!.seq }] },
        ],
      }),
    };
    await runtime.close();
    await boot();
    await shareInterview("jonas", ["By email to the AP inbox", "I email the buyer", "Maya decides"]);
    await shareInterview("maya", ["Shared inbox", "I email the buyer when it is missing", "The CFO"]);
    await runtime.analysis!.drain();
    const r = await results();
    expect(r.analysis.status).toBe("idle");
    expect(r.findings.map((f) => [f.statement, f.kind, f.mentionCount])).toEqual([["Missing POs wait for the buyer", "wait", 2]]);
    expect(r.findings[0]!.evidence.map((e) => e.attribution)).toEqual(["a participant", "a participant"]);
    expect(JSON.stringify(r)).not.toMatch(/negative|Member/);
  });

  it("retries a failing analysis with backoff, then marks it failed after 3 attempts", async () => {
    let calls = 0;
    port = { analyzeSession: async () => { calls += 1; throw new Error("provider down"); } };
    await runtime.close();
    await boot();
    await shareInterview("jonas", ["a", "b", "c"]);
    await runtime.analysis!.drain();
    expect(calls).toBe(1);
    expect((await results()).analysis.status).toBe("queued");
    clock = new Date(clock.getTime() + 31_000);
    await runtime.analysis!.drain();
    clock = new Date(clock.getTime() + 121_000);
    await runtime.analysis!.drain();
    expect(calls).toBe(3);
    expect((await results()).analysis.status).toBe("failed");
    clock = new Date(clock.getTime() + 3_600_000);
    await runtime.analysis!.drain();
    expect(calls).toBe(3);
  });

  it("shows needs_credit when the host has no AI credit", async () => {
    port = { analyzeSession: async () => { throw new AnalysisNeedsCreditError(); } };
    await runtime.close();
    await boot();
    await shareInterview("jonas", ["a", "b", "c"]);
    await runtime.analysis!.drain();
    expect((await results()).analysis.status).toBe("needs_credit");
  });

  it("re-runs a job whose lease expired (a crashed worker)", async () => {
    port = { analyzeSession: async () => ({ findings: [] }) };
    await runtime.close();
    await boot();
    await shareInterview("jonas", ["a", "b", "c"]);
    await handle.db.updateTable("discovery_jobs").set({ status: "running", attempts: 1, lease_until: new Date(clock.getTime() - 1000) }).execute();
    await runtime.analysis!.drain();
    expect(await handle.db.selectFrom("discovery_jobs").select(["status", "attempts"]).execute()).toEqual([{ status: "done", attempts: 2 }]);
  });

  it("keeps results admin-only", async () => {
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/results`, { actor: "member:jonas" }))).status).toBe(403);
  });
});
