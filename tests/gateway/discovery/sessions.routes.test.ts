import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { CONSENT_POLICY_VERSION, defaultInterviewDraft, DiscoveryEventPageSchema, INTERVIEW_LIMITS, InvitationListSchema, MyInterviewSchema, RespondentSessionSchema, SharedTranscriptListSchema, SESSION_STATES, SESSION_TRANSITIONS } from "../../../packages/contracts/src/discovery/index.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { appendDiscoveryEvent } from "../../../packages/gateway/src/discovery/events.js";
import { CLOSING_TIME_UP, interviewScript, populationFor, SessionService, sourcesFor } from "../../../packages/gateway/src/discovery/session-service.js";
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
type Actor = "admin" | `member:${string}`;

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

  const interviewPath = () => `/api/discovery/programmes/${pid}/interviews/${iid}`;
  /** The organiser invites these members (idempotent). */
  const invite = (...actors: Array<`member:${string}`>) =>
    runtime.interviews!.invite(pid, iid, { people: actors.map((actor) => ({ kind: "member" as const, actorId: actor.slice(7), displayName: `Person ${actor.slice(7)}`, roleLabel: "", teamLabel: "" })), message: "", dueAt: null });
  const mine = async (actor: Actor) => MyInterviewSchema.parse(await (await app.request(req(`${interviewPath()}/mine`, { actor }))).json());
  /** "I agree, start" for the card this person is looking at right now. */
  const startBody = async (actor: Actor) => ({ mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash: (await mine(actor)).consentCard.cardHash } });
  const postStart = async (actor: Actor, body?: unknown) => app.request(req(`${interviewPath()}/sessions`, { method: "POST", actor, body: body ?? (await startBody(actor)) }));
  const begin = async (actor: `member:${string}` = "member:jonas") => {
    await invite(actor);
    return RespondentSessionSchema.parse(await (await postStart(actor)).json());
  };
  const invitationRows = async () => InvitationListSchema.parse(await (await app.request(req(`${interviewPath()}/invitations`))).json()).items;
  const answer = (sid: string, rev: number, text: string, actor: Actor = "member:jonas") => app.request(req(`/api/discovery/sessions/${sid}/answers`, { method: "POST", actor, body: { baseRevision: rev, text } }));
  const control = (session: { id: string; revision: number }, action: "pause" | "resume" | "end", actor: Actor = "member:jonas") =>
    app.request(req(`/api/discovery/sessions/${session.id}/${action}`, { method: "POST", actor, body: { baseRevision: session.revision } }));
  const share = (session: { id: string; revision: number }, actor: Actor, showName = false, keepAudio = false) =>
    app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor, body: { baseRevision: session.revision, showName, keepAudio } }));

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
    expect(invitations.items[0]).toMatchObject({ status: "in_progress", progress: "Answering" });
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

  it("preserves the reviewed transcript for the respondent and withholds it from the organiser below three shares", async () => {
    let session = await begin();
    for (const text of ["By email", "The AP clerk", "None"]) session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text)).json());
    const respondentSeq = session.segments.find((s) => s.speaker === "respondent")!.seq;
    session = RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}/segments/${respondentSeq}`, { method: "PATCH", actor: "member:jonas", body: { baseRevision: session.revision, text: "By email to the AP inbox" } }))).json());
    expect(session.segments.find((s) => s.seq === respondentSeq)).toMatchObject({ text: "By email to the AP inbox", edited: true });
    expect(session.hiddenNameLabel).toBe("a participant");
    clock = new Date("2026-12-08T09:12:00.000Z");
    const shared = await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision, showName: false, keepAudio: false } }));
    expect(shared.status).toBe(200);
    const own = RespondentSessionSchema.parse(await shared.json());
    expect(own.state).toBe("shared");
    expect(own.segments.find((segment) => segment.seq === respondentSeq)?.text).toBe("By email to the AP inbox");
    const transcripts = SharedTranscriptListSchema.parse(await (await app.request(req(`${interviewPath()}/transcripts`))).json());
    expect(transcripts).toEqual({ items: [], nextCursor: null, aggregate: { completed: 0, minimumGroup: 3 } });
    // A withheld session is no cursor: it answers like any ID the programme was never shown.
    expect((await app.request(req(`${interviewPath()}/transcripts?cursor=${session.id}`))).status).toBe(400);
    const invitations = await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/invitations`))).json();
    expect(invitations.items[0]).toMatchObject({ status: "in_progress", progress: "Finished · reviewing" });
    const overview = await (await app.request(req(`/api/discovery/programmes/${pid}/overview`))).json();
    expect(overview.stats[0]).toMatchObject({ value: 0, detail: "of 1 invited" });
  });

  it("records completion at Share, never moves a hidden-name sharer's named row, and counts hidden completions only in groups of three", async () => {
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    const stat = async () => (await (await app.request(req(`/api/discovery/programmes/${pid}/overview`))).json()).stats[0];
    const events = async () => DiscoveryEventPageSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/events`))).json()).items;
    const jonas = async () => (await invitationRows()).find(({ participant }) => participant.displayName === "Person jonas");
    await invite("member:waiting");
    await invite("member:jonas");
    let session = RespondentSessionSchema.parse(await (await postStart("member:jonas")).json());
    session = RespondentSessionSchema.parse(await (await control(session, "end", "member:jonas")).json());
    const reviewing = { home: await stat(), row: await jonas(), events: await events() };
    expect(reviewing.home).toMatchObject({ value: 0, detail: "of 2 invited" });

    clock = new Date("2026-12-08T09:12:00.000Z");
    expect((await share(session, "member:jonas")).status).toBe(200);
    // Completion is on record, apart from any release.
    expect(await handle.db.selectFrom("discovery_invitations").select("completed_at").where("id", "=", reviewing.row!.id).executeTakeFirstOrThrow()).toEqual({ completed_at: clock });
    // Nothing the organiser can read moved when Share was pressed: no count, no status, no event.
    expect({ home: await stat(), row: await jonas(), events: await events() }).toEqual(reviewing);
    // The next UTC day changes nothing either. One completion appearing on the 9th, by name or
    // as a count of one, would say that Jonas shared on the 8th.
    clock = new Date("2026-12-09T00:00:00.000Z");
    expect(await sessions.discloseCompletions()).toBe(0);
    expect({ home: await stat(), row: await jonas(), events: await events() }).toEqual(reviewing);
    expect(await transcriptList()).toEqual({ items: [], nextCursor: null, aggregate: { completed: 0, minimumGroup: 3 } });

    // Two more people share on the 9th. Three hidden completions are counted together, from the 10th.
    clock = new Date("2026-12-09T10:00:00.000Z");
    await finish("member:b");
    await finish("member:c");
    clock = new Date("2026-12-09T23:59:59.000Z");
    expect(await sessions.discloseCompletions()).toBe(0);
    expect(await stat()).toMatchObject({ value: 0, detail: "of 4 invited" });
    const before = (await events()).length;
    clock = new Date("2026-12-10T00:00:00.000Z");
    expect(await sessions.discloseCompletions()).toBe(3);
    expect(await sessions.discloseCompletions()).toBe(0);
    expect(await stat()).toMatchObject({ value: 3, detail: "of 4 invited" });
    expect((await transcriptList()).aggregate).toEqual({ completed: 3, minimumGroup: 3 });
    // The total moved; no name did. Each sharer's row reads exactly as it did during review.
    expect(await doneNames()).toEqual([]);
    expect(await jonas()).toEqual(reviewing.row);
    // An open Home is told to refresh, with the day only.
    expect((await events()).slice(before)).toMatchObject([{ type: "session.state", payload: { interviewId: iid }, at: "2026-12-10T00:00:00.000Z" }]);
    clock = new Date("2026-12-11T09:00:00.000Z");
    const reminded = await (await app.request(req(`${interviewPath()}/invitations/remind`, { method: "POST", body: { invitationIds: [reviewing.row!.id] } }))).json();
    expect(reminded).toMatchObject({ reminded: [], skipped: [{ id: reviewing.row!.id, reason: "not_open" }] });
  });

  /** Start (an admin enrols themselves), answer once, end and Share. */
  const finish = async (actor: Actor, showName = false) => {
    if (actor !== "admin") await invite(actor);
    const session = RespondentSessionSchema.parse(await (await postStart(actor)).json());
    const answered = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, `Private evidence from ${actor}`, actor)).json());
    const ended = RespondentSessionSchema.parse(await (await control(answered, "end", actor)).json());
    const own = RespondentSessionSchema.parse(await (await share(ended, actor, showName)).json());
    expect(own.state).toBe("shared");
    return own;
  };
  const transcriptList = async () => SharedTranscriptListSchema.parse(await (await app.request(req(`${interviewPath()}/transcripts`))).json());
  const doneNames = async () => (await invitationRows()).filter(({ status }) => status === "done").map(({ participant }) => participant.displayName).sort();

  it("never counts an organiser's own interview towards an anonymous cohort, and a release changes no named status", async () => {
    // The organiser knows which transcript is theirs. Counting it would leave two plausible
    // authors for the others, and one more known answer would identify the last person.
    await finish("admin");
    await finish("member:a");
    await finish("member:b");
    expect((await transcriptList()).items).toEqual([]);
    expect(await doneNames()).toEqual([]);
    const reviewing = (await invitationRows()).map(({ status, progress }) => ({ status, progress }));

    await finish("member:c");
    // Three respondents who are not organisers: the cohort is released, with the organiser's own.
    expect((await transcriptList()).items).toHaveLength(4);
    expect(await doneNames()).toEqual([]);
    expect((await invitationRows()).map(({ status, progress }) => ({ status, progress }))).toEqual([...reviewing, { status: "in_progress", progress: "Finished · reviewing" }]);
    const rows = await handle.db.selectFrom("discovery_interview_sessions as s").innerJoin("discovery_participants as p", "p.id", "s.participant_id").select(["p.actor_id", "s.organiser"]).execute();
    expect(rows.filter((row) => row.organiser).map((row) => row.actor_id)).toEqual(["owner_1"]);
  });

  const inviteTo = (team: string, ...actorIds: string[]) =>
    runtime.interviews!.invite(pid, iid, { people: actorIds.map((actorId) => ({ kind: "member" as const, actorId, displayName: `Person ${actorId}`, roleLabel: "Clerk", teamLabel: team })), message: "", dueAt: null });

  it("shows a team's hidden-name completions in steps of three, and named ones at once", async () => {
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    const coverage = async () => {
      const { done, byTeam } = await runtime.interviews!.coverage(pid);
      return { done, Finance: byTeam.Finance!.done, Sales: byTeam.Sales!.done };
    };
    await inviteTo("Finance", "f1", "f2", "f3", "named");
    await inviteTo("Sales", "s1", "s2", "s3");
    await finish("member:named", true);
    for (const who of ["f1", "f2", "s1"] as const) await finish(`member:${who}`);
    expect(await coverage()).toEqual({ done: 1, Finance: 1, Sales: 0 });
    clock = new Date("2026-12-09T00:00:00.000Z");
    expect(await sessions.discloseCompletions()).toBe(3);
    // Three completions join the total. No team has three, so no team row says whose they are.
    expect(await coverage()).toEqual({ done: 4, Finance: 1, Sales: 0 });
    for (const who of ["f3", "s2", "s3"] as const) await finish(`member:${who}`);
    expect(await coverage()).toEqual({ done: 4, Finance: 1, Sales: 0 });
    clock = new Date("2026-12-10T00:00:00.000Z");
    expect(await sessions.discloseCompletions()).toBe(3);
    expect(await coverage()).toEqual({ done: 7, Finance: 4, Sales: 3 });
  });

  it("does not count a group of completions that a respondent who organises today would complete", async () => {
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    for (const who of ["a", "b", "c"] as const) await finish(`member:${who}`);
    // b becomes an organiser after sharing. They know their own Share day, which leaves two.
    await handle.db.updateTable("discovery_programmes").set({ created_by: "b" }).where("id", "=", pid).execute();
    clock = new Date("2026-12-09T00:00:00.000Z");
    expect(await sessions.discloseCompletions()).toBe(0);
    expect((await transcriptList()).aggregate.completed).toBe(0);
    await finish("member:d");
    clock = new Date("2026-12-10T00:00:00.000Z");
    expect(await sessions.discloseCompletions()).toBe(4);
  });

  it("previews the fallback label until this person's own cohort is released, whoever else shares", async () => {
    await inviteTo("Finance", "viewer", "mate1", "mate2");
    const view = async () => RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}`, { actor: "member:viewer" }))).json());
    let session = RespondentSessionSchema.parse(await (await postStart("member:viewer")).json());
    session = RespondentSessionSchema.parse(await (await control(session, "end", "member:viewer")).json());
    expect(session.hiddenNameLabel).toBe("a participant");
    await finish("member:mate1");
    await finish("member:mate2");
    // A label counted from live shares would change here, the moment a known teammate pressed Share.
    expect((await view()).hiddenNameLabel).toBe("a participant");
    // Once the viewer's own cohort is released, the label is the one its transcripts carry.
    const own = RespondentSessionSchema.parse(await (await share(session, "member:viewer")).json());
    expect(own.hiddenNameLabel).toBe("Clerk, Finance");
    expect((await transcriptList()).items.map(({ attribution }) => attribution)).toEqual(["Clerk, Finance", "Clerk, Finance", "Clerk, Finance"]);
  });

  it("checks who organises today when it publishes an anonymous cohort and each time it serves one", async () => {
    await finish("member:a");
    await finish("member:b");
    // b shared as a member and is made an organiser afterwards: the role stored at Share is stale.
    await handle.db.updateTable("discovery_programmes").set({ created_by: "b" }).where("id", "=", pid).execute();
    await finish("member:c");
    // b knows which transcript is theirs, so a, b and c leave only two plausible authors.
    expect(await transcriptList()).toEqual({ items: [], nextCursor: null, aggregate: { completed: 0, minimumGroup: 3 } });
    const own = await finish("member:d");
    expect((await transcriptList()).items).toHaveLength(4);

    // a becomes an organiser after the release: the cohort is checked again on every read.
    await handle.db.updateTable("discovery_interviews").set({ created_by: "a" }).where("id", "=", iid).execute();
    expect(await transcriptList()).toEqual({ items: [], nextCursor: null, aggregate: { completed: 0, minimumGroup: 3 } });
    expect((await app.request(req(`${interviewPath()}/transcripts?cursor=${own.id}`))).status).toBe(400);
    // The release and consent records are kept: only the individual reading is withheld.
    const stored = await handle.db.selectFrom("discovery_interview_sessions").select(["released_at", "released_attribution"]).execute();
    expect(stored.every((row) => row.released_at !== null && row.released_attribution !== null)).toBe(true);
    expect(await handle.db.selectFrom("discovery_consents").select("id").where("decision", "=", "shared").execute()).toHaveLength(4);
  });

  it("withholds a cohort from a reader who wrote one of its three transcripts, and from a promoted admin's cohort", async () => {
    await finish("member:a");
    await finish("member:b");
    await finish("member:c");
    expect((await transcriptList()).items).toHaveLength(3);
    const options = { db: handle.db as never, interviews: runtime.interviews!, now: () => clock };
    // Whoever reads is an organiser now, whatever was stored when they shared.
    expect((await new SessionService(options).sharedTranscripts(pid, iid, null, undefined, "a")).items).toEqual([]);
    // The admin role is looked up for every author, not taken from the session.
    const promoted = new SessionService({ ...options, isOrganiser: (actorId) => actorId === "b" });
    expect((await promoted.sharedTranscripts(pid, iid, null, undefined, "owner_1")).items).toEqual([]);
    expect((await new SessionService(options).sharedTranscripts(pid, iid, null, undefined, "owner_1")).items).toHaveLength(3);
  });

  it("publishes a named transcript at its own Share and anonymous ones only in cohorts of three", async () => {
    const respondents = ["named-a", "named-b", "hidden-a", "hidden-b", "hidden-c", "later-a", "later-b", "later-c"];
    for (const [index, person] of respondents.entries()) {
      clock = new Date(Date.UTC(2026, 11, 8 + index, 9));
      const own = await finish(`member:${person}`, index < 2);
      const released = (await transcriptList()).items;
      expect(released).toHaveLength(index < 4 ? Math.min(index + 1, 2) : index < 7 ? 5 : 8);
      // Only people who chose to show their name appear as done when they share.
      expect(await doneNames()).toEqual(["Person named-a", "Person named-b"].slice(0, Math.min(index + 1, 2)));
      if (index >= 2 && released.length <= index) {
        expect(released.some(({ sessionId }) => sessionId === own.id)).toBe(false);
        expect((await app.request(req(`${interviewPath()}/transcripts?cursor=${own.id}`))).status).toBe(400);
      }
    }
    const items = (await transcriptList()).items;
    expect(items.filter(({ attribution }) => attribution !== "a participant").map(({ attribution, sharedOn }) => [attribution, sharedOn]).sort()).toEqual([
      ["Person named-a", "2026-12-08"], ["Person named-b", "2026-12-09"],
    ]);
    expect(items.filter(({ attribution }) => attribution === "a participant").map(({ sharedOn }) => sharedOn).sort()).toEqual([
      "2026-12-12", "2026-12-12", "2026-12-12", "2026-12-15", "2026-12-15", "2026-12-15",
    ]);
  });

  /**
   * Hidden-name shares with no release record, as an upgrade can leave them. Their IDs sort
   * before any new session's, so they fill a page that is read in ID order.
   */
  const seedUnreleasedShares = async (count: number) => {
    const earlier = new Date("2026-12-01T09:00:00.000Z");
    const base32 = "abcdefghijklmnopqrstuvwxyz234567";
    const backlog = Array.from({ length: count }, (_, n) => {
      const tail = `${"2".repeat(24)}${base32[n >> 5]}${base32[n & 31]}`;
      return { participant: `dpt_${tail}`, invitation: `dinv_${tail}`, session: `dss_${tail}`, actor: `earlier_${n}` };
    });
    await handle.db.insertInto("discovery_participants").values(backlog.map((row) => ({
      id: row.participant, programme_id: pid, kind: "member", actor_id: row.actor, email_hmac: null, email_enc: null, display_name: "Earlier person", role_label: "", team_label: "", created_at: earlier,
    }))).execute();
    await handle.db.insertInto("discovery_invitations").values(backlog.map((row) => ({
      id: row.invitation, programme_id: pid, interview_id: iid, participant_id: row.participant, status: "in_progress", progress: "Finished · reviewing", invited_at: earlier, updated_at: earlier, completed_at: earlier,
    }))).execute();
    await handle.db.insertInto("discovery_interview_sessions").values(backlog.map((row) => ({
      id: row.session, programme_id: pid, interview_id: iid, invitation_id: row.invitation, participant_id: row.participant,
      state: "shared", mode: "text", max_minutes: 20, question_index: 1, revision: 3, show_name: false, keep_audio: false,
      started_at: earlier, last_active_at: earlier, ended_at: earlier, shared_at: earlier, created_at: earlier, updated_at: earlier,
    }))).execute();
  };

  it("publishes a named transcript at its own Share behind a backlog of 500 unreleased hidden-name shares", async () => {
    await seedUnreleasedShares(500);
    const own = await finish("member:named", true);
    // The roster says Done at once, so the transcript has to be readable at once as well.
    expect(await doneNames()).toEqual(["Person named"]);
    expect(await handle.db.selectFrom("discovery_interview_sessions").select(["released_at", "released_attribution"]).where("id", "=", own.id).executeTakeFirstOrThrow())
      .toEqual({ released_at: clock, released_attribution: "Person named" });
    // The earlier hidden-name shares are handled on their own, and all of them: here as one cohort.
    const pending = await handle.db.selectFrom("discovery_interview_sessions").select((eb) => eb.fn.countAll<string>().as("n")).where("released_at", "is", null).executeTakeFirstOrThrow();
    expect(Number(pending.n)).toBe(0);
  });

  it("releases a hidden-name backlog larger than one page in the same Share", async () => {
    await seedUnreleasedShares(503);
    await finish("member:hidden");
    const cohorts = await handle.db.selectFrom("discovery_interview_sessions").select(["release_cohort", (eb) => eb.fn.countAll<string>().as("n")]).groupBy("release_cohort").execute();
    // Two cohorts, each with at least three authors, and nothing left waiting.
    expect(cohorts.map((row) => Number(row.n)).sort((a, b) => a - b)).toEqual([4, 500]);
    expect(cohorts.every((row) => row.release_cohort !== null)).toBe(true);
  });

  it("answers with aggregate evidence only while individual transcripts stay withheld", async () => {
    await finish("member:named", true);
    await finish("member:a");
    await finish("member:b");
    const list = await transcriptList();
    // Two hidden-name shares are not readable one by one, and their number is not reported.
    expect(list.items.map(({ attribution }) => attribution)).toEqual(["Person named"]);
    expect(list.aggregate).toEqual({ completed: 1, minimumGroup: 3 });
    expect(JSON.stringify(list)).not.toContain("waitingFor");
  });

  it("freezes everything a respondent sees once someone has started", async () => {
    await begin();
    const current = await runtime.interviews!.get(pid, iid);
    const put = (d: unknown) => app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}`, { method: "PUT", body: { baseRevision: current.revision, draft: d } }));
    // Each of these would make one cohort member's session, card or transcript differ from the others'.
    expect((await put({ ...current.draft, title: "How we really pay suppliers" })).status).toBe(400);
    expect((await put({ ...current.draft, interviewer: { ...current.draft.interviewer, name: "Marker" } })).status).toBe(400);
    expect((await put({ ...current.draft, interviewer: { ...current.draft.interviewer, maxMinutes: 30 } })).status).toBe(400);
    expect((await put({ ...current.draft, privacy: { ...current.draft.privacy, keepAudioOnHost: false } })).status).toBe(400);
    expect((await runtime.interviews!.get(pid, iid)).revision).toBe(current.revision);
    // Organiser-side planning stays editable.
    expect((await put({ ...current.draft, purpose: "Find the slow steps", goals: ["Map every step", "Find rework"] })).status).toBe(200);
  });

  it("appends the share consent choices once and leaves the start consent intact", async () => {
    const actor = "member:jonas";
    const session = await begin(actor);
    const before = await handle.db.selectFrom("discovery_consents").selectAll().executeTakeFirstOrThrow();
    const ended = RespondentSessionSchema.parse(await (await control(session, "end", actor)).json());
    expect((await share(ended, actor, true, false)).status).toBe(200);
    expect((await share(ended, actor, false, true)).status).toBe(409);
    const consents = await handle.db.selectFrom("discovery_consents").selectAll().orderBy("id", "asc").execute();
    expect(consents).toHaveLength(2);
    expect(consents[0]).toEqual(before);
    expect(consents[1]).toMatchObject({
      programme_id: pid, participant_id: before.participant_id, subject: session.id, decision: "shared",
      policy_version: CONSENT_POLICY_VERSION, show_name: true, keep_audio: false, channel: "matrix", at: clock,
    });
  });

  it("keeps personalised greeting and stop lines out of anonymous evidence", async () => {
    const respondents = ["member:one", "member:two", "member:three"] as const;
    for (const [index, actor] of respondents.entries()) {
      const current = await runtime.interviews!.get(pid, iid);
      const name = `Interviewer ${index + 1}`;
      // Sessions recorded before respondent-facing settings were frozen can differ like this.
      await handle.db.updateTable("discovery_interviews").set({ draft: JSON.stringify({ ...current.draft, interviewer: { ...current.draft.interviewer, name } }) }).where("id", "=", iid).execute();
      const session = await begin(actor);
      expect(session.segments[0]!.text).toContain(name);
      const answered = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, `Evidence ${index + 1}`, actor)).json());
      const ended = RespondentSessionSchema.parse(await (await control(answered, "end", actor)).json());
      expect((await share(ended, actor)).status).toBe(200);
    }

    const { items } = SharedTranscriptListSchema.parse(await (await app.request(req(`${interviewPath()}/transcripts`))).json());
    expect(items).toHaveLength(3);
    expect(items.flatMap(({ segments }) => segments).filter(({ speaker }) => speaker === "respondent").map(({ text }) => text).sort()).toEqual(["Evidence 1", "Evidence 2", "Evidence 3"]);
    expect(items.flatMap(({ segments }) => segments).filter(({ speaker }) => speaker === "interviewer").every(({ topicId }) => topicId !== null)).toBe(true);
  });

  it("does not remind respondents in review or waiting for anonymous publication", async () => {
    for (const actor of ["member:reviewing", "member:shared"] as const) {
      const session = await begin(actor);
      const ended = RespondentSessionSchema.parse(await (await control(session, "end", actor)).json());
      if (actor === "member:shared") expect((await share(ended, actor)).status).toBe(200);
    }
    clock = new Date(clock.getTime() + 2 * 86_400_000);
    const rows = await invitationRows();
    expect(rows.map(({ status, progress }) => ({ status, progress }))).toEqual([
      { status: "in_progress", progress: "Finished · reviewing" },
      { status: "in_progress", progress: "Finished · reviewing" },
    ]);
    const invitationIds = rows.map(({ id }) => id);
    const result = await app.request(req(`${interviewPath()}/invitations/remind`, { method: "POST", body: { invitationIds } }));
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ reminded: [], delivered: 0, skipped: invitationIds.map((id) => ({ id, reason: "not_open" })) });
  });

  it("declines with one consent row and no session content", async () => {
    await invite("member:tom");
    const { cardHash } = (await mine("member:tom")).consentCard;
    const res = await app.request(req(`${interviewPath()}/decline`, { method: "POST", actor: "member:tom", body: { policyVersion: CONSENT_POLICY_VERSION, cardHash } }));
    expect(res.status).toBe(200);
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);
    expect(await handle.db.selectFrom("discovery_transcript_segments").selectAll().execute()).toEqual([]);
    expect(await handle.db.selectFrom("discovery_consents").select(["decision", "text_sha256"]).execute()).toEqual([{ decision: "declined", text_sha256: cardHash }]);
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

  it("freezes topics and questions once someone started", async () => {
    await begin();
    const current = await runtime.interviews!.get(pid, iid);
    const put = (d: unknown, baseRevision: number) => app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}`, { method: "PUT", body: { baseRevision, draft: d } }));
    const reordered = { ...current.draft, topics: [...current.draft.topics].reverse().map((t) => ({ ...t, required: true })) };
    expect((await put(reordered, current.revision)).status).toBe(400);
    expect((await runtime.interviews!.get(pid, iid)).revision).toBe(current.revision);
  });

  it("refuses follow-up choices it cannot deliver yet", async () => {
    await invite("member:ana");
    const { cardHash } = (await mine("member:ana")).consentCard;
    const res = await app.request(req(`${interviewPath()}/decline`, { method: "POST", actor: "member:ana", body: { policyVersion: CONSENT_POLICY_VERSION, cardHash, followUp: "remind_friday" } }));
    expect(res.status).toBe(400);
  });

  it("previews the hidden-name label counting this person once", () => {
    const shared = [{ id: "a", role_label: "Clerk", team_label: "Finance" }, { id: "b", role_label: "Clerk", team_label: "Finance" }];
    expect(populationFor(shared, "Clerk", "Finance", "a")).toEqual({ sameRoleInTeam: 2, inTeam: 2 });
    expect(populationFor(shared, "Clerk", "Finance", "c")).toEqual({ sameRoleInTeam: 3, inTeam: 3 });
    expect(populationFor(shared, "Clerk", "Finance", null)).toEqual({ sameRoleInTeam: 2, inTeam: 2 });
  });

  it("releases three shared transcripts and pages them by session ID with date-only timing", async () => {
    const ended = [];
    for (const who of ["member:a", "member:b", "member:c"] as const) {
      let session = await begin(who);
      for (const text of ["By email", "The clerk", "None"]) session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, text, who)).json());
      ended.push({ id: session.id, who, revision: session.revision });
    }
    // Share in ascending ID order, so newest-first and ID-first cannot match.
    ended.sort((a, b) => a.id < b.id ? -1 : 1);
    for (const [i, session] of ended.entries()) {
      clock = new Date(Date.parse("2026-12-08T10:00:00.000Z") + i * 60_000);
      expect((await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: session.who, body: { baseRevision: session.revision, showName: false, keepAudio: false } }))).status).toBe(200);
      if (i === 1) {
        expect(await (await app.request(req(`${interviewPath()}/transcripts`))).json()).toEqual({ items: [], nextCursor: null, aggregate: { completed: 0, minimumGroup: 3 } });
      }
    }
    const sessions = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    const first = await sessions.sharedTranscripts(pid, iid, null, 2);
    expect(first.items).toHaveLength(2);
    const second = await sessions.sharedTranscripts(pid, iid, first.nextCursor, 2);
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect([...first.items, ...second.items].map((t) => t.sessionId)).toEqual(ended.map((session) => session.id));
    expect(first.nextCursor).toBe(first.items[1]!.sessionId);
    const route = SharedTranscriptListSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts`))).json());
    expect(route).toMatchObject({ nextCursor: null, aggregate: { completed: 0, minimumGroup: 3 } });
    expect(route.items).toHaveLength(3);
    for (const transcript of route.items) {
      expect(transcript).toMatchObject({ sharedOn: "2026-12-08", attribution: "a participant" });
      expect(Object.keys(transcript.segments[0]!).sort()).toEqual(["seq", "speaker", "text", "topicId"]);
    }
    expect((await app.request(req(`/api/discovery/programmes/${pid}/interviews/${iid}/transcripts?cursor=not*valid`))).status).toBe(400);
    expect((await app.request(req(`${interviewPath()}/transcripts?cursor=dss_aaaaaaaaaaaaaaaaaaaaaaaaaa`))).status).toBe(400);
  });

  it("counts an admin's own new invitation against the programme cap, but lets an invited person start", async () => {
    await begin("member:jonas");
    const limits = INTERVIEW_LIMITS as { invitesPerProgrammeMax: number };
    const saved = limits.invitesPerProgrammeMax;
    limits.invitesPerProgrammeMax = 1;
    try {
      expect((await postStart("admin")).status).toBe(429);
      expect((await postStart("member:jonas")).ok).toBe(true);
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

  it("refuses start and decline from someone who was not invited, and lets an admin start their own interview", async () => {
    const { cardHash } = (await mine("admin")).consentCard;
    const stranger = await postStart("member:stranger", { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash } });
    expect(stranger.status).toBe(403);
    const declined = await app.request(req(`${interviewPath()}/decline`, { method: "POST", actor: "member:stranger", body: { policyVersion: CONSENT_POLICY_VERSION, cardHash } }));
    expect(declined.status).toBe(403);
    // Nothing was created for them: no participant, invitation, consent or session.
    for (const table of ["discovery_participants", "discovery_invitations", "discovery_consents", "discovery_interview_sessions"]) {
      expect(await handle.db.selectFrom(table).selectAll().execute()).toEqual([]);
    }
    // "Start my own interview": the admin enrols themselves.
    const own = await postStart("admin");
    expect(own.status).toBe(201);
    expect((await invitationRows()).map((row) => row.status)).toEqual(["in_progress"]);
    // An admin who has not started cannot decline an invitation that does not exist.
    const service = new SessionService({ db: handle.db as never, interviews: runtime.interviews!, now: () => clock });
    await expect(service.decline(pid, iid, { actorId: "owner_2", displayName: "Other admin" }, cardHash)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("only returns a member's consent card and session for their own invitation", async () => {
    await invite("member:jonas");
    const uninvited = await app.request(req(`${interviewPath()}/mine`, { actor: "member:stranger" }));
    expect(uninvited.status).toBe(403);
    expect(await uninvited.json()).toEqual({ error: "forbidden" });
    expect(await mine("member:jonas")).toMatchObject({ invited: true, session: null });
    const own = await begin("member:jonas");
    expect((await mine("member:jonas")).session?.id).toBe(own.id);
  });

  it("publishes only interview IDs and day-level timestamps for session state and share events", async () => {
    let session = await begin();
    const progress = [(await invitationRows())[0]!.progress];
    clock = new Date("2026-12-08T09:07:00.000Z");
    session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, "By email")).json());
    progress.push((await invitationRows())[0]!.progress);
    session = RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}/pause`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision } }))).json());
    progress.push((await invitationRows())[0]!.progress);
    session = RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}/end`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision } }))).json());
    progress.push((await invitationRows())[0]!.progress);
    clock = new Date("2026-12-08T09:19:30.000Z");
    await app.request(req(`/api/discovery/sessions/${session.id}/share`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision, showName: false, keepAudio: false } }));
    progress.push((await invitationRows())[0]!.progress);
    expect(progress).toEqual(["Started", "Answering", "Paused", "Finished · reviewing", "Finished · reviewing"]);

    // Older builds stored the session ID and revision on the event itself.
    await handle.db.transaction().execute((trx) => appendDiscoveryEvent(trx, pid, "session.shared", { sessionId: session.id, interviewId: iid, revision: session.revision }, clock));
    const events = DiscoveryEventPageSchema.parse(await (await app.request(req(`/api/discovery/programmes/${pid}/events`))).json());
    const sessionEvents = events.items.filter((event) => event.type.startsWith("session."));
    expect(sessionEvents.map((event) => event.type)).toEqual(["session.state", "session.state", "session.state", "session.shared"]);
    for (const event of sessionEvents) {
      expect(event.payload).toEqual({ interviewId: iid });
      expect(event.at).toBe("2026-12-08T00:00:00.000Z");
    }
  });

  it("binds consent to the exact card the person saw", async () => {
    await invite("member:jonas");
    const seen = (await mine("member:jonas")).consentCard;
    expect(seen.cardHash).toBe(createHash("sha256").update(seen.text).digest("hex"));
    expect((await postStart("member:jonas", { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION } })).status).toBe(400);

    // The organiser changes the length while the card is open: the card text changes.
    const current = await runtime.interviews!.get(pid, iid);
    await runtime.interviews!.update(pid, iid, current.revision, { ...current.draft, interviewer: { ...current.draft.interviewer, maxMinutes: current.draft.interviewer.maxMinutes === 30 ? 20 : 30 } });
    const stale = await postStart("member:jonas", { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash: seen.cardHash } });
    expect(stale.status).toBe(409);
    const conflict = await stale.json();
    expect(conflict.error).toBe("revision_conflict");
    expect(conflict.current.text).not.toBe(seen.text);
    expect(conflict.current.cardHash).toBe(createHash("sha256").update(conflict.current.text).digest("hex"));
    expect(await handle.db.selectFrom("discovery_consents").selectAll().execute()).toEqual([]);
    expect(await handle.db.selectFrom("discovery_interview_sessions").selectAll().execute()).toEqual([]);

    const agreed = await postStart("member:jonas", { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash: conflict.current.cardHash } });
    expect(agreed.status).toBe(201);
    expect((await handle.db.selectFrom("discovery_consents").select("text_sha256").execute()).map((r) => r.text_sha256)).toEqual([conflict.current.cardHash]);
    // Starting again returns the same session, whatever card the retry carries.
    const again = await postStart("member:jonas", { mode: "text", consent: { decision: "agreed", policyVersion: CONSENT_POLICY_VERSION, cardHash: seen.cardHash } });
    expect((await again.json()).id).toBe((await agreed.json()).id);
  });

  it("stops at the time limit without storing the late answer", async () => {
    let session = await begin();
    session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, "By email")).json());
    // Inside the grace period an answer still counts.
    clock = new Date(Date.parse(session.startedAt!) + (session.maxMinutes + 1) * 60_000);
    session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, "The AP clerk")).json());
    expect(session.state).toBe("active");
    clock = new Date(Date.parse(session.startedAt!) + (session.maxMinutes + 2) * 60_000);
    const late = await answer(session.id, session.revision, "A late answer");
    expect(late.status).toBe(200);
    session = RespondentSessionSchema.parse(await late.json());
    expect(session.state).toBe("ended");
    expect(session.segments.map((s) => s.text)).not.toContain("A late answer");
    expect(session.segments.at(-1)).toMatchObject({ speaker: "interviewer", text: CLOSING_TIME_UP });
    expect(JSON.stringify(await handle.db.selectFrom("discovery_transcript_segments").select("text").execute())).not.toContain("A late answer");
    // The topic whose question was never answered is not done.
    expect(Object.fromEntries(session.topics.map((t) => [t.id, t.state]))).toEqual({ receiving: "done", exceptions: "pending" });
  });

  it("ends a paused interview on resume at its accepted deadline even after the draft is extended", async () => {
    const interview = await runtime.interviews!.get(pid, iid);
    const short = await runtime.interviews!.update(pid, iid, interview.revision, { ...interview.draft, interviewer: { ...interview.draft.interviewer, maxMinutes: 5 } });
    let session = await begin();
    session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, "Saved earlier")).json());
    session = RespondentSessionSchema.parse(await (await control(session, "pause")).json());
    expect(session.state).toBe("paused");
    const extended = { ...short.draft, interviewer: { ...short.draft.interviewer, maxMinutes: 30 } };
    await expect(runtime.interviews!.update(pid, iid, short.revision, extended)).rejects.toMatchObject({ code: "invalid_request" });
    // A draft changed before the freeze existed still cannot move a deadline the respondent accepted.
    await handle.db.updateTable("discovery_interviews").set({ draft: JSON.stringify(extended) }).where("id", "=", iid).execute();
    clock = new Date(Date.parse(session.startedAt!) + 7 * 60_000);
    const ended = RespondentSessionSchema.parse(await (await control(session, "resume")).json());
    expect(ended).toMatchObject({ state: "ended", maxMinutes: 5 });
    expect(ended.segments.filter(({ speaker }) => speaker === "respondent").map(({ text }) => text)).toEqual(["Saved earlier"]);
    expect(ended.segments.at(-1)?.text).toMatch(/time limit/);
    expect((await invitationRows())[0]?.progress).toBe("Finished · reviewing");
  });

  it("requires the displayed card on decline and leaves a stale request unrecorded", async () => {
    const actor = "member:jonas";
    await invite(actor);
    const seen = (await mine(actor)).consentCard;
    const decline = (body: unknown) => app.request(req(`${interviewPath()}/decline`, { method: "POST", actor, body }));
    const missing = await decline({ policyVersion: CONSENT_POLICY_VERSION });
    const current = await runtime.interviews!.get(pid, iid);
    await runtime.interviews!.update(pid, iid, current.revision, { ...current.draft, interviewer: { ...current.draft.interviewer, maxMinutes: 30 } });
    const stale = await decline({ policyVersion: CONSENT_POLICY_VERSION, cardHash: seen.cardHash });
    expect(stale.status).toBe(409);
    expect(missing.status).toBe(400);
    const conflict = await stale.json();
    expect(conflict).toMatchObject({ error: "revision_conflict", current: (await mine(actor)).consentCard });
    expect(conflict.current.cardHash).not.toBe(seen.cardHash);
    expect(await handle.db.selectFrom("discovery_consents").selectAll().execute()).toEqual([]);
    expect((await invitationRows())[0]!.status).toBe("invited");
    expect((await decline({ policyVersion: CONSENT_POLICY_VERSION, cardHash: conflict.current.cardHash })).status).toBe(200);
    expect(await handle.db.selectFrom("discovery_consents").select(["decision", "text_sha256"]).execute()).toEqual([{ decision: "declined", text_sha256: conflict.current.cardHash }]);
  });

  it("marks only answered topics done when the interview ends early", async () => {
    let session = await begin();
    session = RespondentSessionSchema.parse(await (await answer(session.id, session.revision, "By email")).json());
    expect(Object.fromEntries(session.topics.map((t) => [t.id, t.state]))).toEqual({ receiving: "current", exceptions: "pending" });
    session = RespondentSessionSchema.parse(await (await app.request(req(`/api/discovery/sessions/${session.id}/end`, { method: "POST", actor: "member:jonas", body: { baseRevision: session.revision } }))).json());
    expect(session.state).toBe("ended");
    expect(Object.fromEntries(session.topics.map((t) => [t.id, t.state]))).toEqual({ receiving: "pending", exceptions: "pending" });
  });

  it("derives every write's allowed source states from the one transition table", () => {
    for (const to of SESSION_STATES) {
      for (const from of sourcesFor(to)) expect(SESSION_TRANSITIONS[from]).toContain(to);
    }
    expect(sourcesFor("shared")).toEqual(["ended"]);
    expect(sourcesFor("pending")).toEqual([]);
  });
});
