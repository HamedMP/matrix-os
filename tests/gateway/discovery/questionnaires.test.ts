import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { csvCell, QuestionnaireResponsesSchema, QuestionnaireSchema } from "../../../packages/contracts/src/discovery/index.js";
import { QUESTIONNAIRE_TEMPLATES } from "../../../packages/gateway/src/discovery/catalog/questionnaire-templates.js";
import { summarise } from "../../../packages/gateway/src/discovery/questionnaire-service.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

const draft = {
  title: "Close pulse", intro: "", team: "Finance",
  questions: [
    { id: "how_long", prompt: "How many days does close take?", required: true, type: "number", unit: "days" },
    { id: "pain", prompt: "How painful is close?", required: false, type: "scale" },
    { id: "tools", prompt: "Tools", required: false, type: "multi", options: ["Excel", "ERP"], allowOther: true },
    { id: "notes", prompt: "Anything else?", required: false, type: "long" },
  ],
};

describe("questionnaires (B2)", () => {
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
  async function published() {
    const q = QuestionnaireSchema.parse(await (await call(`/programmes/${pid}/questionnaires`, { method: "POST", body: { draft } })).json());
    return QuestionnaireSchema.parse(await (await call(`/programmes/${pid}/questionnaires/${q.id}`, { method: "PUT", body: { baseRevision: q.revision, draft, status: "published" } })).json());
  }
  const answer = (qid: string, actor: `member:${string}`, questionId: string, value: unknown) => call(`/programmes/${pid}/questionnaires/${qid}/answers`, { method: "PUT", actor, body: { questionId, answer: value } });

  it("ships six valid team templates, three ported from finna", () => {
    expect(QUESTIONNAIRE_TEMPLATES.map((t) => t.team).sort()).toEqual(["Finance", "General", "HR", "IT", "Operations", "Sales"]);
    expect(QUESTIONNAIRE_TEMPLATES.filter((t) => t.source === "ported").map((t) => t.title)).toEqual(["Process Discovery: How Work Gets Done", "Month-End Close Discovery", "AI Readiness: Team Pulse"]);
    for (const t of QUESTIONNAIRE_TEMPLATES) expect(t.questions.length).toBeLessThanOrEqual(50);
  });

  it("creates from a template and refuses to publish an empty questionnaire", async () => {
    const fromTemplate = await (await call(`/programmes/${pid}/questionnaires`, { method: "POST", body: { templateId: "finance-close" } })).json();
    expect(fromTemplate.draft.questions).toHaveLength(16);
    const empty = await (await call(`/programmes/${pid}/questionnaires`, { method: "POST", body: { draft: { title: "", intro: "", team: "", questions: [] } } })).json();
    expect((await call(`/programmes/${pid}/questionnaires/${empty.id}`, { method: "PUT", body: { baseRevision: 1, draft: empty.draft, status: "published" } })).status).toBe(400);
  });

  it("autosaves idempotently, checks answers against the question, and locks after submit", async () => {
    const q = await published();
    expect((await answer(q.id, "member:a", "how_long", { kind: "number", value: 5 })).status).toBe(200);
    expect((await answer(q.id, "member:a", "how_long", { kind: "number", value: 6 })).status).toBe(200);
    expect((await answer(q.id, "member:a", "tools", { kind: "choice", selected: ["Notion"] })).status).toBe(400);
    expect((await answer(q.id, "member:a", "pain", { kind: "number", value: 3 })).status).toBe(400);
    expect((await call(`/programmes/${pid}/questionnaires/${q.id}/submit`, { method: "POST", actor: "member:b", body: {} })).status).toBe(400);
    const mine = await (await call(`/programmes/${pid}/questionnaires/${q.id}/mine`, { actor: "member:a" })).json();
    expect(mine.answers.how_long).toEqual({ kind: "number", value: 6 });
    expect((await call(`/programmes/${pid}/questionnaires/${q.id}/submit`, { method: "POST", actor: "member:a", body: {} })).status).toBe(200);
    expect((await answer(q.id, "member:a", "notes", { kind: "text", text: "late" })).status).toBe(400);
  });

  it("summarises submitted answers only, aggregated, and never one person's text", async () => {
    const q = await published();
    await answer(q.id, "member:a", "how_long", { kind: "number", value: 4 });
    await answer(q.id, "member:a", "pain", { kind: "scale", value: 5 });
    await answer(q.id, "member:a", "notes", { kind: "text", text: "Secret about Maya" });
    await call(`/programmes/${pid}/questionnaires/${q.id}/submit`, { method: "POST", actor: "member:a", body: {} });
    await answer(q.id, "member:b", "how_long", { kind: "number", value: 99 });
    const r = QuestionnaireResponsesSchema.parse(await (await call(`/programmes/${pid}/questionnaires/${q.id}/responses`)).json());
    expect(r.done).toBe(1);
    expect(r.people.map((p) => [p.status, p.answered, p.total]).sort()).toEqual([["done", 3, 4], ["open", 1, 4]]);
    expect(r.summaries.find((s) => s.questionId === "how_long")).toEqual({ kind: "number", questionId: "how_long", answered: 1, mean: 4, total: 4 });
    expect(r.summaries.find((s) => s.questionId === "pain")).toMatchObject({ kind: "scale", histogram: [0, 0, 0, 0, 1], mean: 5 });
    expect(r.summaries.find((s) => s.questionId === "tools")).toMatchObject({ answered: 0 });
    expect(JSON.stringify(r)).not.toContain("Secret");
    expect((await call(`/programmes/${pid}/questionnaires/${q.id}/responses`, { actor: "member:a" })).status).toBe(403);
  });

  it("exports CSV with labels, not names, and escapes formula cells", async () => {
    const q = await published();
    await answer(q.id, "member:a", "how_long", { kind: "number", value: 4 });
    await answer(q.id, "member:a", "notes", { kind: "text", text: "=HYPERLINK(\"http://evil\")" });
    await call(`/programmes/${pid}/questionnaires/${q.id}/submit`, { method: "POST", actor: "member:a", body: {} });
    const csv = await (await call(`/programmes/${pid}/questionnaires/${q.id}/responses.csv`)).text();
    expect(csv.split("\n")[1]).toBe(`a participant,4,,,"'=HYPERLINK(""http://evil"")"`);
    expect(csv).not.toContain("Member");
  });

  it("gives null means for an empty set (no fake zero average) and escapes every CSV formula prefix", () => {
    expect(summarise({ id: "n", prompt: "n", required: false, type: "number" }, [])).toEqual({ kind: "number", questionId: "n", answered: 0, mean: null, total: null });
    expect(summarise({ id: "s", prompt: "s", required: false, type: "scale" }, [])).toMatchObject({ mean: null });
    for (const value of ["=1+1", "+1", "-1", "@SUM(A1)", "\t1", "\r1"]) expect(csvCell(value).replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvCell("plain")).toBe("plain");
  });
});
