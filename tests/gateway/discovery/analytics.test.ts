import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInterviewDraft, InterviewAnalyticsSchema } from "../../../packages/contracts/src/discovery/index.js";
import { weekStart } from "../../../packages/gateway/src/discovery/analytics-service.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { createTestDb, headerActor, req, startAsInvitedMember, staticGate } from "./helpers.js";

describe("interview analytics (R13, 78.8)", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let clock: Date;

  beforeEach(async () => {
    handle = await createTestDb();
    clock = new Date("2026-12-08T09:00:00.000Z");
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0, now: () => clock });
    app = new Hono().route("/api/discovery", runtime.routes);
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  async function programmeWithInterview(title: string) {
    const pid = (await runtime.programmes!.create("owner_1", { title, teams: ["Ops"], weeks: 4 })).programme.id;
    const iid = (await runtime.interviews!.publish(pid, (await runtime.interviews!.create(pid, "owner_1", { ...defaultInterviewDraft(["Ops"]), title: `${title} interview`, goals: ["g"], topics: [{ id: "t", title: "T", required: true, questions: ["Q?"] }] })).id, 1)).id;
    return { pid, iid };
  }
  async function complete(pid: string, iid: string, member: string) {
    const actor = `member:${member}` as const;
    let s = await (await startAsInvitedMember(app, runtime, pid, iid, actor)).json();
    clock = new Date(clock.getTime() + 12 * 60_000);
    s = await (await app.request(req(`/api/discovery/sessions/${s.id}/answers`, { method: "POST", actor, body: { baseRevision: s.revision, text: "answer" } }))).json();
    await app.request(req(`/api/discovery/sessions/${s.id}/share`, { method: "POST", actor, body: { baseRevision: s.revision, showName: false, keepAudio: false } }));
  }

  it("covers all programmes over the last 6 weeks by default, or one programme", async () => {
    const a = await programmeWithInterview("A");
    const b = await programmeWithInterview("B");
    await complete(a.pid, a.iid, "x");
    await complete(b.pid, b.iid, "y");
    await runtime.interviews!.invite(b.pid, b.iid, { people: [{ kind: "member", actorId: "z", displayName: "Z", roleLabel: "", teamLabel: "" }], message: "", dueAt: null });
    const card = (await (await app.request(req(`/api/discovery/programmes/${b.pid}/interviews/${b.iid}/mine`, { actor: "member:z" }))).json()).consentCard;
    await app.request(req(`/api/discovery/programmes/${b.pid}/interviews/${b.iid}/decline`, { method: "POST", actor: "member:z", body: { policyVersion: card.policyVersion, cardHash: card.cardHash } }));
    const all = InterviewAnalyticsSchema.parse(await (await app.request(req("/api/discovery/analytics/interviews"))).json());
    expect(all).toMatchObject({ programmeId: null, started: 2, completed: 2, declined: 1, averageMinutes: 12, targetMinutes: 15 });
    expect(all.perWeek).toHaveLength(6);
    expect(all.perWeek.at(-1)!.completed).toBe(2);
    const one = InterviewAnalyticsSchema.parse(await (await app.request(req(`/api/discovery/analytics/interviews?programmeId=${a.pid}`))).json());
    expect(one.completed).toBe(1);
    expect(one.perInterview.map((i) => i.title)).toEqual(["A interview"]);
    expect(JSON.stringify(all)).not.toContain("answer");
  });

  it("is admin-only, shows no fake average for an empty window, and exports an escaped CSV", async () => {
    expect((await app.request(req("/api/discovery/analytics/interviews", { actor: "member" }))).status).toBe(403);
    const empty = InterviewAnalyticsSchema.parse(await (await app.request(req("/api/discovery/analytics/interviews"))).json());
    expect(empty.averageMinutes).toBeNull();
    expect(empty.targetMinutes).toBeNull();
    await programmeWithInterview("=cmd");
    const csv = await (await app.request(req("/api/discovery/analytics/interviews.csv"))).text();
    expect(csv.split("\n")[1]!.startsWith("'=cmd,'=cmd interview")).toBe(true);
  });

  it("starts weeks on Monday (UTC)", () => {
    expect(weekStart(new Date("2026-12-08T09:00:00Z")).toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(weekStart(new Date("2026-12-13T23:59:00Z")).toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });
});
