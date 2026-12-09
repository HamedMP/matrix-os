import { randomUUID } from "node:crypto";
import {
  ATTRIBUTION_K,
  INTERVIEW_LIMITS,
  SHARED_TRANSCRIPTS_PAGE,
  TranscriptCursorSchema,
  attributionFor,
  type SharedTranscriptList,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";

export interface SharedParticipant { id: string; role_label: string; team_label: string }

/** Counts a respondent once in the population used for the attribution preview. */
export function populationFor(shared: readonly SharedParticipant[], role: string, team: string, self: string | null) {
  const extra = self && !shared.some((p) => p.id === self) ? 1 : 0;
  return {
    sameRoleInTeam: shared.filter((r) => r.role_label === role && r.team_label === team).length + extra,
    inTeam: shared.filter((r) => r.team_label === team).length + extra,
  };
}

function sharedSessions(db: DiscoveryDb | DiscoveryTrx, programmeId: string, interviewId: string) {
  return db.selectFrom("discovery_interview_sessions as s")
    .where("s.interview_id", "=", interviewId)
    .where("s.programme_id", "=", programmeId)
    .where("s.state", "=", "shared");
}

/** Unreleased shares read in one page. The usual backlog is two hidden-name shares. */
const PENDING_RELEASE_MAX = 500;

/**
 * Whether an actor administers Discover on this host today (the admin role). The role lives
 * outside Discover's tables, so it is asked for by actor ID each time it matters.
 * swarm-stub: WS-11 resolveOrgPrincipal replaces the host's owner list.
 */
export type OrganiserLookup = (actorId: string) => boolean | Promise<boolean>;

export interface CohortEligibility {
  /** The admin-role lookup. Absent means only stored rows and `known` establish an organiser. */
  isOrganiser?: OrganiserLookup | undefined;
  /** Actors known to organise right now, such as the admin reading the transcripts. */
  known?: ReadonlyArray<string | null | undefined>;
}

/**
 * Answers "does this actor organise the programme now?" from current state: its owner and
 * creator, the interview's author, the admin role, and `known`. A role stored on a session is
 * a record of the past and is never enough on its own to count someone as a plausible author.
 */
export async function currentOrganisers(db: DiscoveryDb | DiscoveryTrx, programmeId: string, interviewId: string, eligibility: CohortEligibility = {}) {
  const stored = await db.selectFrom("discovery_programmes as g")
    .innerJoin("discovery_interviews as i", "i.programme_id", "g.id")
    .select(["g.owner_id", "g.created_by", "i.created_by as author"])
    .where("g.id", "=", programmeId).where("i.id", "=", interviewId)
    .executeTakeFirst();
  const organisers = new Set<string>(stored ? [stored.owner_id, stored.created_by, stored.author] : []);
  for (const actorId of eligibility.known ?? []) if (actorId) organisers.add(actorId);
  // One answer per actor for this publication or read. Bounded by the rows the caller reads.
  const asked = new Map<string, boolean>();
  return async (actorId: string | null): Promise<boolean> => {
    if (actorId === null) return false;
    if (organisers.has(actorId)) return true;
    let answer = asked.get(actorId);
    if (answer === undefined) {
      answer = eligibility.isOrganiser ? Boolean(await eligibility.isOrganiser(actorId)) : false;
      asked.set(actorId, answer);
    }
    return answer;
  };
}

/**
 * Release policy for shared transcripts (spec 2790 R10, R12). The caller holds the programme lock.
 *
 * Invariant: a hidden-name transcript is readable one by one only inside a verified cohort: at
 * least ATTRIBUTION_K hidden-name responses whose authors do not administer the programme.
 * - A named response is published at its own Share and is never counted: its author is known.
 * - An organiser's own response is never counted: the organiser knows which transcript it is.
 *   It is released with the next cohort so it stays one of several.
 * - Who organises is asked again for every candidate when the cohort is published, and for
 *   every member each time the cohort is read (see currentOrganisers and the listing). The role
 *   a session stored at Start or Share only ever excludes; someone found to organise is marked.
 * - A verified cohort is stored as `release_cohort`. A hidden-name release without one, from an
 *   earlier head, keeps its record but is never served one by one.
 * - Until a cohort exists, and whenever one stops verifying, the programme gets aggregate
 *   evidence only (see the listing).
 * - A release never writes to an invitation. The named roster must not change in step with a
 *   cohort, or its status changes would list the cohort's authors.
 */
export async function publishSharedTranscripts(
  trx: DiscoveryTrx, programmeId: string, interviewId: string, at: Date, eligibility: CohortEligibility = {},
  /** The session whose Share this transaction records, when it shows its author's name. */
  namedShare: string | null = null,
): Promise<void> {
  const pending = (showName: boolean) => sharedSessions(trx, programmeId, interviewId)
    .where("s.released_at", "is", null).where("s.show_name", "=", showName)
    .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
    .select(["s.id as session_id", "s.organiser", "p.id", "p.actor_id", "p.display_name", "p.role_label", "p.team_label"]);
  /** One write per label: a cohort usually carries one or two. */
  const release = async (rows: Array<{ session_id: string; label: string }>, cohortId: string | null) => {
    const byLabel = new Map<string, string[]>();
    for (const row of rows) byLabel.set(row.label, [...(byLabel.get(row.label) ?? []), row.session_id]);
    for (const [label, ids] of byLabel) {
      await trx.updateTable("discovery_interview_sessions")
        .set({ released_at: at, released_attribution: label.slice(0, 160), release_cohort: cohortId })
        .where("id", "in", ids).where("state", "=", "shared").where("released_at", "is", null)
        .execute();
    }
    return rows.length;
  };
  let released = 0;

  // 1. Named responses. The one being shared now is read by its ID, so no backlog of earlier
  //    shares can stand between a named Share and its transcript. Earlier named shares with no
  //    release record follow, a page per publication.
  const named = [
    ...(namedShare ? await pending(true).where("s.id", "=", namedShare).execute() : []),
    ...await pending(true).$if(namedShare !== null, (qb) => qb.where("s.id", "<>", namedShare!)).orderBy("s.id", "asc").limit(PENDING_RELEASE_MAX).execute(),
  ];
  released += await release(named.map((row) => ({
    session_id: row.session_id,
    label: attributionFor({ roleLabel: row.role_label, teamLabel: row.team_label, displayName: row.display_name, showName: true }, { sameRoleInTeam: 0, inTeam: 0 }).label,
  })), null);

  // 2. Hidden-name responses, on their own. Each page is judged as a cohort by itself: people
  //    who may count come first, so organisers' responses cannot fill a page. An interview holds
  //    at most the programme's invitation cap, which bounds the pages one publication reads.
  const organises = await currentOrganisers(trx, programmeId, interviewId, eligibility);
  for (let page = 0; page < Math.ceil(INTERVIEW_LIMITS.invitesPerProgrammeMax / PENDING_RELEASE_MAX); page += 1) {
    const hidden = await pending(false).orderBy("s.organiser", "asc").orderBy("s.id", "asc").limit(PENDING_RELEASE_MAX).execute();
    const promoted: string[] = [];
    const cohort: typeof hidden = [];
    for (const row of hidden) {
      if (row.organiser) continue;
      if (await organises(row.actor_id)) promoted.push(row.session_id);
      else cohort.push(row);
    }
    if (promoted.length) await trx.updateTable("discovery_interview_sessions").set({ organiser: true }).where("id", "in", promoted).execute();
    if (cohort.length < ATTRIBUTION_K) break;
    // Everyone in the cohort receives the same release date and cohort ID. Role and team labels
    // must be supported by the counted members alone: named shares, organisers and people in
    // earlier releases cannot be plausible authors for its transcripts.
    released += await release(hidden.map((row) => ({
      session_id: row.session_id,
      label: attributionFor({ roleLabel: row.role_label, teamLabel: row.team_label, displayName: row.display_name, showName: false }, populationFor(cohort, row.role_label, row.team_label, null)).label,
    })), randomUUID());
    if (hidden.length < PENDING_RELEASE_MAX) break;
  }
  if (released) await appendDiscoveryEvent(trx, programmeId, "session.shared", { interviewId }, at);
}

/**
 * The cohorts whose transcripts may be read one by one right now: those that still hold at
 * least ATTRIBUTION_K authors who do not organise the programme. Checked on every read, since
 * a member can become an organiser after the release.
 */
async function verifiedCohorts(trx: DiscoveryTrx, programmeId: string, interviewId: string, eligibility: CohortEligibility): Promise<string[]> {
  const members = await sharedSessions(trx, programmeId, interviewId)
    .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
    .select(["s.release_cohort", "s.organiser", "p.actor_id"])
    .where("s.released_at", "is not", null).where("s.show_name", "=", false).where("s.release_cohort", "is not", null)
    .limit(INTERVIEW_LIMITS.invitesPerProgrammeMax)
    .execute();
  const organises = await currentOrganisers(trx, programmeId, interviewId, eligibility);
  const authors = new Map<string, number>();
  for (const member of members) {
    if (member.release_cohort === null || member.organiser || await organises(member.actor_id)) continue;
    authors.set(member.release_cohort, (authors.get(member.release_cohort) ?? 0) + 1);
  }
  return [...authors].filter(([, count]) => count >= ATTRIBUTION_K).map(([cohort]) => cohort);
}

export async function listReleasedTranscripts(
  db: DiscoveryDb, programmeId: string, interviewId: string, cursor: string | null, pageSize: number = SHARED_TRANSCRIPTS_PAGE,
  eligibility: CohortEligibility = {},
): Promise<SharedTranscriptList> {
  const limit = Math.min(Math.max(pageSize, 1), SHARED_TRANSCRIPTS_PAGE);
  return db.transaction().setIsolationLevel("repeatable read").execute(async (trx) => {
    // Aggregate evidence for everything not readable one by one: completions shown by name in
    // the roster, plus hidden-name completions already counted in a group (see
    // SessionService.discloseCompletions). The number of withheld shares is never reported; in
    // a small interview it would say who pressed Share, and when.
    const done = await trx.selectFrom("discovery_invitations").select((eb) => eb.fn.countAll<string>().as("n"))
      .where("interview_id", "=", interviewId).where("programme_id", "=", programmeId)
      .where((eb) => eb.or([eb("status", "=", "done"), eb("completion_counted_at", "is not", null)]))
      .executeTakeFirstOrThrow();
    const aggregate: SharedTranscriptList["aggregate"] = { completed: Number(done.n), minimumGroup: ATTRIBUTION_K };

    // A named transcript is readable from its own Share. A hidden-name one is readable only
    // while its cohort verifies; any other release answers like a share that was never shown.
    const cohorts = await verifiedCohorts(trx, programmeId, interviewId, eligibility);
    const released = sharedSessions(trx, programmeId, interviewId).where("s.released_at", "is not", null)
      .where((eb) => eb.or([eb("s.show_name", "=", true), ...(cohorts.length ? [eb("s.release_cohort", "in", cohorts)] : [])]));
    let query = released.select(["s.id", "s.show_name", "s.released_at", "s.released_attribution"]).$narrowType<{
      released_at: Date; released_attribution: string;
    }>();
    if (cursor) {
      const id = TranscriptCursorSchema.parse(cursor);
      if (!(await released.select("s.id").where("s.id", "=", id).executeTakeFirst())) throw new DiscoveryError("invalid_request");
      query = query.where("s.id", ">", id);
    }

    const page = await query.orderBy("s.id", "asc").limit(limit + 1).execute();
    const rows = page.slice(0, limit);
    const nextCursor = page.length > limit ? rows.at(-1)?.id ?? null : null;
    if (!rows.length) return { items: [], nextCursor, aggregate };
    const segments = await trx.selectFrom("discovery_transcript_segments").selectAll()
      .where("session_id", "in", rows.map((row) => row.id)).orderBy("seq", "asc").execute();
    const bySession = new Map<string, typeof segments>();
    for (const segment of segments) {
      const existing = bySession.get(segment.session_id);
      if (existing) existing.push(segment);
      else bySession.set(segment.session_id, [segment]);
    }
    return {
      items: rows.map((row) => ({
        sessionId: row.id,
        attribution: row.released_attribution,
        sharedOn: new Date(row.released_at).toISOString().slice(0, 10),
        // Greetings can contain the organiser's editable title and interviewer name.
        // Keep these and the session-specific stop lines private in anonymous evidence.
        segments: (bySession.get(row.id) ?? [])
          .filter((segment) => row.show_name || segment.speaker === "respondent" || segment.topic_id !== null)
          .map((segment) => ({ seq: segment.seq, speaker: segment.speaker, text: segment.text, topicId: segment.topic_id })),
      })),
      nextCursor,
      aggregate,
    };
  });
}
