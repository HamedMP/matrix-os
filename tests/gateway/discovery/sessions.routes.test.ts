import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { CONSENT_POLICY_VERSION, defaultInterviewDraft, INTERVIEW_LIMITS, RespondentSessionSchema, SharedTranscriptListSchema, SESSION_STATES, SESSION_TRANSITIONS } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { interviewScript, populationFor, SessionService, sourcesFor } from "../../../packages/gateway/src/discovery/session-service.js";
import { createTestDb, headerActor, programmeBody, req, staticGate } from "./helpers.js";

const draft = {
  ...defaultInterviewDraft(["Finance"]),
  title: "How we pay suppliers",
  goals: ["Map every step"],
  topics: [
    { id: "exceptions", title: "Exceptions", required: false, questions: [] },
    { id: "receiving", title: "Receiving invoices", required: true, questions: ["Where does an invoice arrive first?", "Who checks it?"] },
  ],
};
const start = { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } };

describe("member text interviews: consent, answer, review and share", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let runtime: DiscoveryRuntime;
  let app: Hono;
  let clock: Date;
  let pid: string;
  let iid: string;

  beforeEach(async () => {
    handle = await createTestDb();
    clock = new Date("2026-12-08T09:00:00.000Z");
    runtime = await startDiscovery({ kysely: handle.db, ownerId: "owner_1", hostLabel: "this computer", gate: staticGate("all"), resolveActor: headerActor, hostKey: hostKeyFromBytes(randomBytes(32)), now: () => clock });
    app = new Hono().route("/api/discovery", runtime.routes);
    pid = (await (await app.request(req("/api/discovery/programmes", { method: "POST", body: programmeBody }))).json()).programme.id;
    const created = await runtime.interviews!.create(pid, "owner_1", draft);
    iid = (await runtime.interviews!.publish(pid, created.id, 1)).id;
  });
  afterEach(async () => { await runtime.close(); await handle.destroy(); });

  const begin = async (actor: `member:${string}` = "member:jonas") => RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor, body: start }))).json());
  const answer = (sid: string, rev: number, text: string, actor: `member:${string}` = "member:jonas") => app.request(req(`/api/discovery/sessions/${sid}/answers`, { method: "POST", actor, body: { baseRevision: rev, text } }));

  it("asks required topics first and ends after the last question", async () => {
    expect(interviewScript(draft).map((q) => q.topicId)).toEqual(["receiving", "receiving", "exceptions"]);
    let session = await begin();
    expect(session.state).toBe("active");
    expect(session.segments.map((s) => s.speaker)).toEqual(["interviewer", "interviewer"]);
    expect(session.segments[1]!.text).toBe("Where does an invoice arrive first?");
    for (const text of ["By email to the AP inbox", "The AP clerk", "Credit notes go to Maya"]) {
      session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text)).json());
    }
    expect(session.state).toBe("ended");
    expect(session.topics.every((t) => t.state === "done")).toBe(true);
  });

  it("writes a consent row before any session content, and nothing is readable by the programme before Share", async () => {
    const session = await begin();
    const consents = await handle.db.selectFrom("discovery_consents").selectAll().execute();
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ decision: "agreed", policy_version: CONSENT_POLICY_VERSION, channel: "matrix" });
    await answer(session.id, session.revision, "A private answer");
    const transcripts = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts`))).json();
    expect(transcripts.items).toEqual([]);
    const invitations = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/invitations`))).json();
    expect(JSON.stringify(invitations)).not.toContain("A private answer");
    expect(invitations.items[0]).toMatchObject({ status: "in_progress", progress: "Answering · 0 min" });
  });

  it("hides another person's session (404) and lets only admins read shared transcripts", async () => {
    const session = await begin();
    expect((await app.request(req(`/api/discovery/sessions/${session.id}`, { actor: "member:maya" }))).status).toBe(404);
    expect((await answer(session.id, session.revision, "hijack", "member:maya")).status).toBe(404);
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts`, { actor: "member:jonas" }))).status).toBe(403);
  });

  it("is a single writer: of two answers on the same revision, one wins", async () => {
    const session = await begin();
    const results = await Promise.all(["first", "second"].map((text) => answer(session.id, session.revision, text)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const after = RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}`, { actor: "member:jonas" }))).json());
    expect(after.segments.filter((s) => s.speaker === "respondent")).toHaveLength(1);
  });

  it("reviews, edits, then shares in one step: organiser sees done and an anonymous label", async () => {
    let session = await begin();
    for (const text of ["By email", "The AP clerk", "None"]) session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text)).json());
    const respondentSeq = session.segments.find((s) => s.speaker === "respondent")!.seq;
    session = RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}/segments/${respondentSeq}`, { method: "PATCH", actor: "member:jonas", body: { baseRevision: session.revision, text: "By email to the AP inbox" } }))).json());
    expect(session.segments.find((s) => s.seq === respondentSeq)).toMatchObject({ text: "By email to the AP inbox", edited: true });
    expect(session.hiddenNameLabel).toBe("a participant");
    clock = new Date("2026-12-08T09:12:00.000Z");
    const shared = await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision, showName: false, keepAudio: false } }));
    expect(shared.status).toBe(200);
    const transcripts = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts`))).json();
    expect(transcripts.items).toHaveLength(1);
    expect(transcripts.items[0].attribution).toBe("a participant");
    expect(JSON.stringify(transcripts)).not.toContain("Member");
    const invitations = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/invitations`))).json();
    expect(invitations.items[0].status).toBe("done");
    const overview = await (await app.request(req(`/api/discovery/programmes/${pid}/overview`))).json();
    expect(overview.stats[0]).toMatchObject({ value: 1, detail: "of 1 invited" });
  });

  it("declines with one consent row and no session content", async () => {
    const res = await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/decline`, { method: "POST", actor: "member:tom", body: { policyVersion: CONSENT_POLICY_VERSION } }));
    expect(res.status).toBe(200);
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
    expect(await handle.db.selectFrom("discovery_transcript_segments").selectAll().execute()).toEqual([]);
    expect((await handle.db.selectFrom("discovery_consents").select("decision").execute()).map((r) => r.decision)).toEqual(["declined"]);
    const invitations = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/invitations`))).json();
    expect(invitations.items[0]).toMatchObject({ status: "declined", progress: null });
  });

  it("deletes everything only with the typed confirmation, and the consent record cannot be rewritten", async () => {
    const session = await begin();
    await app.request(req(`/api/discovery/sessions/${session.id}/pause`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision } }));
    expect((await app.request(req(`/api/discovery/sessions/${session.id}`, { method: "DELETE", actor: "member:jonas", body: { confirm: "delete" } }))).status).toBe(400);
    expect((await app.request(req(`/api/discovery/sessions/${session.id}`, { method: "DELETE", actor: "member:jonas", body: { confirm: "DELETE" } }))).status).toBe(200);
    expect(await handle.db.selectFrom("discovery_transcript_segments").selectAll().execute()).toEqual([]);
    expect((await app.request(req(`/api/discovery/sessions/${session.id}`, { actor: "member:jonas" }))).status).toBe(404);
    await expect(handle.db.updateTable("discovery_consents").set({ decision: "withdrawn" }).execute()).rejects.toThrow();
  });

  it("freezes topics and questions once someone started, but keeps the title editable", async () => {
    await begin();
    const current = await runtime.interviews!.get(pid, iid);
    const put = (d: unknown, baseRevision: number) => app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}`, { method: "PUT", body: { baseRevision, draft: d } }));
    const reordered = { ...current.draft, topics: [...current.draft.topics].reverse().map((t) => ({ ...t, required: true })) };
    expect((await put(reordered, current.revision)).status).toBe(400);
    expect((await runtime.interviews!.get(pid, iid)).revision).toBe(current.revision);
    expect((await put({ ...current.draft, title: "How we really pay suppliers" }, current.revision)).status).toBe(200);
  });

  it("refuses follow-up choices it cannot deliver yet", async () => {
    const res = await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/decline`, { method: "POST", actor: "member:ana", body: { policyVersion: CONSENT_POLICY_VERSION, followUp: "remind_friday" } }));
    expect(res.status).toBe(400);
  });

  it("previews the hidden-name label counting this person once", () => {
    const shared = [{ id: "a", role_label: "Clerk", team_label: "Finance" }, { id: "b", role_label: "Clerk", team_label: "Finance" }];
    expect(populationFor(shared, "Clerk", "Finance", "a")).toEqual({ sameRoleInTeam: 2, inTeam: 2 });
    expect(populationFor(shared, "Clerk", "Finance", "c")).toEqual({ sameRoleInTeam: 3, inTeam: 3 });
    expect(populationFor(shared, "Clerk", "Finance", null)).toEqual({ sameRoleInTeam: 2, inTeam: 2 });
  });

  it("pages shared transcripts newest first without dropping older ones", async () => {
    for (const [i, who] of (["member:a", "member:b", "member:c"] as const).entries()) {
      let session = await begin(who);
      for (const text of ["By email", "The clerk", "None"]) session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text, who)).json());
      clock = new Date(Date.parse("2026-12-08T10:00:00.000Z") + i * 60_000);
      expect((await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: who, body: { baseRevision: session.revision, showName: false, keepAudio: false } }))).status).toBe(200);
    }
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    const first = await sessions.sharedTranscripts(pid, iid, null, 2);
    expect(first.items).toHaveLength(2);
    const second = await sessions.sharedTranscripts(pid, iid, first.nextCursor, 2);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((t) => t.sessionId)).size).toBe(3);
    expect(first.items[0]!.sharedAt > first.items[1]!.sharedAt && first.items[1]!.sharedAt > second.items[0]!.sharedAt).toBe(true);
    const route = SharedTranscriptListSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts`))).json());
    expect(route).toMatchObject({ nextCursor: null });
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts?cursor=not*valid`))).status).toBe(400);
  });

  it("counts a member's new invitation against the programme cap, but lets them reuse their own", async () => {
    await begin("member:jonas");
    const limits = INTERVIEW_LIMITS as { invitesPerProgrammeMax: number };
    const saved = limits.invitesPerProgrammeMax;
    limits.invitesPerProgrammeMax = 1;
    try {
      const other = await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor: "member:ana", body: start }));
      expect(other.status).toBe(429);
      const again = await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/sessions`, { method: "POST", actor: "member:jonas", body: start }));
      expect(again.ok).toBe(true);
    } finally {
      limits.invitesPerProgrammeMax = saved;
    }
  });

  it("expires unshared content after the idle window and marks the invitation expired", async () => {
    const session = await begin();
    await answer(session.id, session.revision, "By email");
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    expect(await sessions.sweepExpired(new Date(clock.getTime() + 29 * 86_400_000))).toBe(0);
    expect(await sessions.sweepExpired(new Date(clock.getTime() + 31 * 86_400_000))).toBe(1);
    expect(await handle.db.selectFrom("discovery_transcript_segments").selectAll().where("session_id", "=", session.id).execute()).toEqual([]);
    expect((await handle.db.selectFrom("discovery_interview_sessions").select("state").where("id", "=", session.id).executeTakeFirstOrThrow()).state).toBe("deleted");
    expect((await handle.db.selectFrom("discovery_invitations").select("status").executeTakeFirstOrThrow()).status).toBe("expired");
  });

  it("counts review edits as activity, and a restart after expiry shows the invitation in progress", async () => {
    let session = await begin();
    for (const text of ["By email", "The clerk", "None"]) session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text)).json());
    const seq = session.segments.find((s) => s.speaker === "respondent")!.seq;
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    clock = new Date(clock.getTime() + 20 * 86_400_000);
    expect((await app.request(req(`/api/discovery/sessions/${session.id}/segments/${seq}`, { method: "PATCH", actor: "member:jonas", body: { baseRevision: session.revision, text: "By email, mostly" } }))).status).toBe(200);
    expect(await sessions.sweepExpired(new Date(clock.getTime() + 15 * 86_400_000))).toBe(0);
    expect(await sessions.sweepExpired(new Date(clock.getTime() + 31 * 86_400_000))).toBe(1);
    clock = new Date(clock.getTime() + 32 * 86_400_000);
    await begin();
    expect((await handle.db.selectFrom("discovery_invitations").select("status").executeTakeFirstOrThrow()).status).toBe("in_progress");
  });

  it("never expires shared transcripts", async () => {
    let session = await begin();
    for (const text of ["By email", "The clerk", "None"]) session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text)).json());
    await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision, showName: false, keepAudio: false } }));
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    expect(await sessions.sweepExpired(new Date(clock.getTime() + 400 * 86_400_000))).toBe(0);
  });

  it("derives every write's allowed source states from the one transition table", () => {
    for (const to of SESSION_STATES) {
      for (const from of sourcesFor(to)) expect(SESSION_TRANSITIONS[from]).toContain(to);
    }
    expect(sourcesFor("shared")).toEqual(["ended"]);
    expect(sourcesFor("pending")).toEqual([]);
  });
});
