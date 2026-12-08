import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  QUESTIONNAIRE_PEOPLE_LIMITS,
  QuestionnaireBreakdownSchema,
  QuestionnaireInviteResultSchema,
  QuestionnairePeopleSchema,
  QuestionnaireRemindResultSchema,
  QuestionnaireSchema,
} from "../../../packages/contracts/src/discovery/index.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import type { QuestionnaireDeliveryPort } from "../../../packages/gateway/src/discovery/responses-service.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

const draft = {
  title: "Close pulse", intro: "", team: "Finance",
  questions: [
    { id: "days", prompt: "How many days does close take?", required: true, type: "number" },
    { id: "pain", prompt: "How painful is close?", required: false, type: "scale" },
    { id: "notes", prompt: "Anything else?", required: false, type: "long" },
  ],
};
const HOUR = 60 * 60_000;
const member = (id: string, teamLabel: string, roleLabel = "") => ({ kind: "member" as const, actorId: id, displayName: `Person ${id.toUpperCase()}`, roleLabel, teamLabel });

describe("questionnaire people, reminders and breakdowns (B3, R16)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let pid: string;
  let clock: number;

  async function boot(delivery: QuestionnaireDeliveryPort | null = null) {
    runtime = await startDiscovery({
      kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0,
      hostKey: hostKeyFromBytes(randomBytes(32)), now: () => new Date(clock), questionnaireDelivery: delivery,
    });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await runtime.programmes!.create("owner_1", { title: "P", teams: ["Finance", "HR"], weeks: 4 })).programme.id;
  }
  beforeEach(async () => { handle = await createTestDb(); clock = Date.parse("2026-12-08T09:00:00.000Z"); });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  const call = (path: string, init: Parameters<typeof req>[1] = {}) => app.request(req(`/api/discovery/programmes/${pid}${path}`, init));
  async function created() {
    return QuestionnaireSchema.parse(await (await call("/questionnaires", { method: "POST", body: { draft } })).json());
  }
  async function published() {
    const q = await created();
    return QuestionnaireSchema.parse(await (await call(`/questionnaires/${q.id}`, { method: "PUT", body: { baseRevision: q.revision, draft, status: "published" } })).json());
  }
  const invite = (qid: string, people: unknown[]) => call(`/questionnaires/${qid}/invitations`, { method: "POST", body: { people } });
  const people = async (qid: string) => QuestionnairePeopleSchema.parse(await (await call(`/questionnaires/${qid}/people`)).json());
  const remind = async (qid: string, invitationIds: string[]) => QuestionnaireRemindResultSchema.parse(await (await call(`/questionnaires/${qid}/invitations/remind`, { method: "POST", body: { invitationIds } })).json());
  const answer = (qid: string, who: string, questionId: string, value: unknown) => call(`/questionnaires/${qid}/answers`, { method: "PUT", actor: `member:${who}`, body: { questionId, answer: value } });
  const submit = (qid: string, who: string, body: unknown = {}) => call(`/questionnaires/${qid}/submit`, { method: "POST", actor: `member:${who}`, body });
  async function respond(qid: string, who: string, days: number, pain?: number, showName?: boolean) {
    expect((await answer(qid, who, "days", { kind: "number", value: days })).status).toBe(200);
    if (pain) expect((await answer(qid, who, "pain", { kind: "scale", value: pain })).status).toBe(200);
    expect((await submit(qid, who, showName === undefined ? {} : { showName })).status).toBe(200);
  }

  it("invites members and outside people once, keeps emails only as HMAC and ciphertext, and says nothing was delivered", async () => {
    await boot();
    const q = await published();
    const batch = [member("a", "Finance", "AP clerk"), { kind: "external", email: "Maya@Vendor.example", roleLabel: "", teamLabel: "Vendors" }];
    const first = await invite(q.id, batch);
    expect(first.status).toBe(201);
    expect(QuestionnaireInviteResultSchema.parse(await first.json())).toEqual({ added: 2, alreadyInvited: 0, delivered: 0, notDelivered: 2 });
    expect(await (await invite(q.id, [...batch, member("b", "Finance")])).json()).toEqual({ added: 1, alreadyInvited: 2, delivered: 0, notDelivered: 1 });
    const stored = await handle.db.selectFrom("discovery_participants").select(["email_hmac", "email_enc", "display_name"]).where("kind", "=", "external").execute();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.email_hmac).toMatch(/^[a-f0-9]{64}$/);
    expect(stored[0]!.display_name).toBe("maya");
    expect(JSON.stringify(await handle.db.selectFrom("discovery_participants").selectAll().execute())).not.toContain("vendor.example");
    expect(JSON.stringify(await handle.db.selectFrom("discovery_questionnaire_invitations").selectAll().execute())).not.toContain("vendor.example");
    expect((await invite(q.id, batch.slice(0, 1))).status).toBe(201);
    expect((await call(`/questionnaires/${q.id}/invitations`, { method: "POST", actor: "member", body: { people: batch } })).status).toBe(403);
    expect((await invite(q.id, [])).status).toBe(400);
    expect((await invite(q.id, [{ kind: "external", email: "not-an-email", roleLabel: "", teamLabel: "" }])).status).toBe(400);
  });

  it("refuses to invite to a draft and holds the per-programme cap without charging a retried batch", async () => {
    await boot();
    const unpublished = await created();
    expect((await invite(unpublished.id, [member("a", "Finance")])).status).toBe(400);
    const q = await published();
    const limits = QUESTIONNAIRE_PEOPLE_LIMITS as { invitesPerProgrammeMax: number };
    const saved = limits.invitesPerProgrammeMax;
    limits.invitesPerProgrammeMax = 2;
    try {
      expect((await invite(q.id, [member("a", "Finance"), member("b", "Finance")])).status).toBe(201);
      expect((await invite(q.id, [member("a", "Finance"), member("b", "Finance")])).status).toBe(201);
      const over = await invite(q.id, [member("c", "Finance")]);
      expect(over.status).toBe(429);
      expect(await over.json()).toEqual({ error: "discovery_capacity" });
    } finally {
      limits.invitesPerProgrammeMax = saved;
    }
  });

  it("lists each person with name, labels, status and progress, and never an answer", async () => {
    await boot();
    const q = await published();
    await invite(q.id, [member("a", "Finance", "AP clerk"), member("b", "Finance"), member("c", "HR")]);
    await answer(q.id, "a", "days", { kind: "number", value: 41 });
    await answer(q.id, "a", "notes", { kind: "text", text: "Secret about Maya" });
    await submit(q.id, "a");
    await answer(q.id, "b", "days", { kind: "number", value: 73 });
    await answer(q.id, "walkin", "days", { kind: "number", value: 5 });
    const list = await people(q.id);
    expect(list.counts).toEqual({ not_started: 1, in_progress: 2, done: 1 });
    const by = Object.fromEntries(list.items.map((p) => [p.displayName, p]));
    expect(by["Person A"]).toMatchObject({ kind: "member", roleLabel: "AP clerk", teamLabel: "Finance", status: "done", answered: 2, total: 3, remind: "not_open" });
    expect(by["Person B"]).toMatchObject({ status: "in_progress", answered: 1, total: 3, remindCount: 0, remind: "too_soon" });
    expect(by["Person C"]).toMatchObject({ teamLabel: "HR", status: "not_started", answered: 0, total: 3 });
    expect(by["Member"]).toMatchObject({ invitationId: null, invitedAt: null, status: "in_progress", remind: "not_invited" });
    const raw = JSON.stringify(list);
    expect(raw).not.toContain("Secret");
    expect(raw).not.toContain("41");
    expect(raw).not.toContain("73");
    expect(Object.keys(list.items[0]!).sort()).toEqual(["answered", "displayName", "invitationId", "invitedAt", "kind", "lastRemindedAt", "participantId", "remind", "remindCount", "roleLabel", "status", "teamLabel", "total"]);
    expect((await call(`/questionnaires/${q.id}/people`, { actor: "member:a" })).status).toBe(403);
  });

  it("reminds at most twice per person, at least 24 hours apart, and a second click reminds nobody", async () => {
    await boot();
    const q = await published();
    await invite(q.id, [member("a", "Finance"), member("b", "Finance")]);
    await respond(q.id, "b", 4);
    const list = await people(q.id);
    const a = list.items.find((p) => p.displayName === "Person A")!.invitationId!;
    const b = list.items.find((p) => p.displayName === "Person B")!.invitationId!;
    const unknown = "dqi_aaaaaaaaaaaaaaaaaaaaaaaaaa";

    expect(await remind(q.id, [a])).toEqual({ reminded: [], skipped: [{ id: a, reason: "too_soon" }], delivered: 0, notDelivered: 0 });
    clock += 24 * HOUR;
    expect(await remind(q.id, [a, b, unknown])).toEqual({ reminded: [a], skipped: [{ id: b, reason: "not_open" }, { id: unknown, reason: "not_found" }], delivered: 0, notDelivered: 1 });
    expect(await remind(q.id, [a])).toEqual({ reminded: [], skipped: [{ id: a, reason: "too_soon" }], delivered: 0, notDelivered: 0 });
    clock += 23 * HOUR;
    expect((await remind(q.id, [a])).skipped).toEqual([{ id: a, reason: "too_soon" }]);
    clock += HOUR;
    expect((await remind(q.id, [a])).reminded).toEqual([a]);
    clock += 48 * HOUR;
    expect((await remind(q.id, [a])).skipped).toEqual([{ id: a, reason: "limit" }]);
    const row = (await people(q.id)).items.find((p) => p.invitationId === a)!;
    expect(row).toMatchObject({ remindCount: 2, remind: "limit" });
    expect((await call(`/questionnaires/${q.id}/invitations/remind`, { method: "POST", body: { invitationIds: [] } })).status).toBe(400);
    expect((await call(`/questionnaires/${q.id}/invitations/remind`, { method: "POST", actor: "member", body: { invitationIds: [a] } })).status).toBe(403);
  });

  it("counts a message as delivered only when a channel accepted it", async () => {
    const sent: string[] = [];
    await boot({
      toMember: async (input) => { if (input.actorId === "b") throw new Error("inbox down"); sent.push(`${input.actorId}:${input.reminder}`); },
      toEmail: async (input) => { sent.push(`${input.to}:${input.reminder}`); },
    });
    const q = await published();
    const res = await (await invite(q.id, [member("a", "Finance"), member("b", "Finance"), { kind: "external", email: "maya@vendor.example", roleLabel: "", teamLabel: "" }])).json();
    expect(res).toEqual({ added: 3, alreadyInvited: 0, delivered: 2, notDelivered: 1 });
    expect(sent.sort()).toEqual(["a:false", "maya@vendor.example:false"]);
    clock += 24 * HOUR;
    const ids = (await people(q.id)).items.map((p) => p.invitationId!);
    const reminded = await remind(q.id, ids);
    expect([reminded.reminded.length, reminded.delivered, reminded.notDelivered]).toEqual([3, 2, 1]);
    expect(sent).toContain("maya@vendor.example:true");
  });

  it("withholds a team or role breakdown for groups under 3 respondents, and never reports an average for nobody", async () => {
    await boot();
    const q = await published();
    await invite(q.id, [
      ...["a", "b", "c"].map((id) => member(id, "Finance", "AP clerk")),
      ...["d", "e", "f"].map((id) => member(id, "Ops", id === "f" ? "Planner" : "Buyer")),
      member("g", "HR", "Recruiter"), member("h", "HR", "Recruiter"),
    ]);
    const breakdown = async (by: string) => call(`/questionnaires/${q.id}/responses/breakdown?by=${by}`);
    expect(QuestionnaireBreakdownSchema.parse(await (await breakdown("team")).json())).toEqual({ by: "team", minGroupSize: 3, groups: [], withheldGroups: 0 });

    for (const [who, days, pain] of [["a", 2, 1], ["b", 4, 2], ["c", 6, 3], ["d", 10, 5], ["e", 20, 5], ["f", 30, 5]] as const) await respond(q.id, who, days, pain);
    await respond(q.id, "g", 100);
    await respond(q.id, "h", 200);
    await answer(q.id, "walkin", "days", { kind: "number", value: 999 });

    const team = QuestionnaireBreakdownSchema.parse(await (await breakdown("team")).json());
    expect(team.withheldGroups).toBe(2);
    expect(team.groups.map((g) => [g.label, g.respondents])).toEqual([["Ops", 3]]);
    expect(team.groups[0]!.summaries.find((s) => s.questionId === "days")).toEqual({ kind: "number", questionId: "days", answered: 3, mean: 20, total: 60 });
    expect(team.groups[0]!.summaries.find((s) => s.questionId === "pain")).toMatchObject({ histogram: [0, 0, 0, 0, 3], mean: 5 });
    expect(JSON.stringify(team)).not.toContain("HR");

    const role = QuestionnaireBreakdownSchema.parse(await (await breakdown("role")).json());
    expect(role.groups.map((g) => [g.label, g.respondents])).toEqual([["AP clerk", 3]]);
    expect(role.withheldGroups).toBe(3);
    expect(role.groups[0]!.summaries.find((s) => s.questionId === "pain")).toMatchObject({ answered: 3, mean: 2 });

    expect((await breakdown("email")).status).toBe(400);
    expect((await call(`/questionnaires/${q.id}/responses/breakdown`)).status).toBe(400);
    expect((await call(`/questionnaires/${q.id}/responses/breakdown?by=team`, { actor: "member:a" })).status).toBe(403);
  });

  it("shows every group when all of them have 3 respondents or more", async () => {
    await boot();
    const q = await published();
    await invite(q.id, [...["a", "b", "c"].map((id) => member(id, "Finance")), ...["d", "e", "f", "g"].map((id) => member(id, "Ops"))]);
    for (const who of ["a", "b", "c", "d", "e", "f", "g"]) await respond(q.id, who, 3);
    const team = QuestionnaireBreakdownSchema.parse(await (await call(`/questionnaires/${q.id}/responses/breakdown?by=team`)).json());
    expect(team.groups.map((g) => [g.label, g.respondents])).toEqual([["Finance", 3], ["Ops", 4]]);
    expect(team.withheldGroups).toBe(0);
    expect(team.groups[0]!.summaries.find((s) => s.questionId === "pain")).toMatchObject({ answered: 0, mean: null });
  });

  it("exports the CSV with attribution labels, and a name only for a person who opted in", async () => {
    await boot();
    const q = await published();
    await invite(q.id, [member("a", "Finance", "AP clerk"), member("b", "Finance", "AP clerk"), member("c", "Finance", "AP clerk"), { kind: "external", email: "maya@vendor.example", roleLabel: "", teamLabel: "" }]);
    await respond(q.id, "a", 1, undefined, true);
    await respond(q.id, "b", 2, undefined, false);
    await respond(q.id, "c", 3);
    const csv = await (await call(`/questionnaires/${q.id}/responses.csv`)).text();
    const cells = csv.trim().split("\n").slice(1).map((line) => line.split(",").slice(0, -3).join(","));
    expect(cells.sort()).toEqual(['"AP clerk, Finance"', '"AP clerk, Finance"', '"Person A, Finance"']);
    expect(csv).not.toContain("Person B");
    expect(csv).not.toContain("Person C");
    expect(csv).not.toContain("vendor.example");
    expect((await submit(q.id, "d", { showName: "yes" })).status).toBe(400);
  });

  it("erasing a person also removes their questionnaire invitation", async () => {
    await boot();
    const q = await published();
    await invite(q.id, [member("a", "Finance"), member("b", "Finance")]);
    const target = (await people(q.id)).items.find((p) => p.displayName === "Person A")!;
    expect((await call(`/participants/${target.participantId}/erase`, { method: "POST", body: { confirm: "DELETE" } })).status).toBe(200);
    expect((await people(q.id)).items.map((p) => p.displayName)).toEqual(["Person B"]);
  });
});
