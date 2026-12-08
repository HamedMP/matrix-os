import {
  ATTRIBUTION_K,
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

/** Unreleased shares read by one publication. The usual backlog is two hidden-name shares. */
const PENDING_RELEASE_MAX = 500;

/**
 * Release policy for shared transcripts (spec 2790 R10, R12). The caller holds the programme lock.
 *
 * Invariant: a hidden-name transcript becomes readable one by one only inside a cohort of at
 * least ATTRIBUTION_K hidden-name responses whose authors do not administer the programme.
 * - A named response is published at its own Share and is never counted: its author is known.
 * - An organiser's own response is never counted: the organiser knows which transcript it is.
 *   It is released with the next cohort so it stays one of several.
 * - Until a cohort exists the programme gets aggregate evidence only (see the listing).
 * - A release never writes to an invitation. The named roster must not change in step with a
 *   cohort, or its status changes would list the cohort's authors.
 */
export async function publishSharedTranscripts(trx: DiscoveryTrx, programmeId: string, interviewId: string, at: Date): Promise<void> {
  const pending = await sharedSessions(trx, programmeId, interviewId).where("s.released_at", "is", null)
    .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
    .select(["s.id as session_id", "s.show_name", "s.organiser", "p.id", "p.display_name", "p.role_label", "p.team_label"])
    .orderBy("s.id", "asc")
    .limit(PENDING_RELEASE_MAX)
    .execute();
  const named = pending.filter((row) => row.show_name);
  const hidden = pending.filter((row) => !row.show_name);
  const cohort = hidden.filter((row) => !row.organiser);
  const release = cohort.length >= ATTRIBUTION_K ? [...named, ...hidden] : named;
  if (!release.length) return;

  // Everyone in the cohort receives the same release date. Role and team labels must be
  // supported by the counted members alone: named shares, organisers and people in earlier
  // releases cannot be plausible authors for its transcripts.
  for (const row of release) {
    const attribution = attributionFor({
      roleLabel: row.role_label, teamLabel: row.team_label, displayName: row.display_name, showName: row.show_name,
    }, populationFor(cohort, row.role_label, row.team_label, null));
    await trx.updateTable("discovery_interview_sessions")
      .set({ released_at: at, released_attribution: attribution.label.slice(0, 160) })
      .where("id", "=", row.session_id)
      .where("state", "=", "shared")
      .where("released_at", "is", null)
      .execute();
  }
  await appendDiscoveryEvent(trx, programmeId, "session.shared", { interviewId }, at);
}

export async function listReleasedTranscripts(
  db: DiscoveryDb, programmeId: string, interviewId: string, cursor: string | null, pageSize: number = SHARED_TRANSCRIPTS_PAGE,
): Promise<SharedTranscriptList> {
  const limit = Math.min(Math.max(pageSize, 1), SHARED_TRANSCRIPTS_PAGE);
  return db.transaction().setIsolationLevel("repeatable read").execute(async (trx) => {
    // Aggregate evidence for everything not readable one by one: completions already shown by
    // name in the roster. The number of withheld shares is never reported; in a small
    // interview it would say who pressed Share, and when.
    const done = await trx.selectFrom("discovery_invitations").select((eb) => eb.fn.countAll<string>().as("n"))
      .where("interview_id", "=", interviewId).where("programme_id", "=", programmeId).where("status", "=", "done")
      .executeTakeFirstOrThrow();
    const aggregate: SharedTranscriptList["aggregate"] = { completed: Number(done.n), minimumGroup: ATTRIBUTION_K };

    const released = sharedSessions(trx, programmeId, interviewId).where("s.released_at", "is not", null);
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
