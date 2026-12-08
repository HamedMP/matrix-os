import { ANALYTICS_DEFAULT_WEEKS, csvCell, InterviewDraftSchema, type InterviewAnalytics } from "@matrix-os/contracts/discovery";
import type { DiscoveryDb } from "./database.js";

const DAY = 24 * 60 * 60_000;
const minutes = (start: Date | string | null, end: Date | string | null) => (start && end ? Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000)) : null);

/** Monday 00:00 UTC of the week containing `at`. */
export function weekStart(at: Date): Date {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - day * DAY);
}

/**
 * R13 analytics across every programme on this host (the admin administers all of them
 * until WS-11 org roles), or one programme. Reads states and timings only.
 */
export class AnalyticsService {
  private readonly now: () => Date;
  constructor(private readonly db: DiscoveryDb, private readonly ownerId: string, now?: () => Date) {
    this.now = now ?? (() => new Date());
  }

  async interviews(programmeId: string | null, weeks = ANALYTICS_DEFAULT_WEEKS): Promise<InterviewAnalytics> {
    const to = this.now();
    const from = new Date(weekStart(to).getTime() - (weeks - 1) * 7 * DAY);
    let interviewsQuery = this.db.selectFrom("discovery_interviews as i").innerJoin("discovery_programmes as p", "p.id", "i.programme_id")
      .select(["i.id", "i.draft", "i.programme_id", "p.title as programme_title"]).where("p.owner_id", "=", this.ownerId).where("i.status", "!=", "draft");
    if (programmeId) interviewsQuery = interviewsQuery.where("i.programme_id", "=", programmeId);
    const interviews = await interviewsQuery.limit(500).execute();
    const ids = interviews.map((i) => i.id);
    const [sessions, invitations] = ids.length ? await Promise.all([
      this.db.selectFrom("discovery_interview_sessions").select(["interview_id", "state", "started_at", "ended_at", "shared_at", "created_at"]).where("interview_id", "in", ids).where("created_at", ">=", from).where("state", "!=", "deleted").execute(),
      this.db.selectFrom("discovery_invitations").select(["interview_id", "status", "updated_at"]).where("interview_id", "in", ids).execute(),
    ]) : [[], []];
    const titles = new Map(interviews.map((i) => {
      const draft = InterviewDraftSchema.safeParse(typeof i.draft === "string" ? JSON.parse(i.draft) : i.draft);
      return [i.id, { title: draft.success ? draft.data.title : "", target: draft.success ? draft.data.interviewer.maxMinutes : null, programmeTitle: i.programme_title }];
    }));
    const done = sessions.filter((s) => s.state === "shared");
    const lengths = done.flatMap((s) => { const m = minutes(s.started_at, s.ended_at); return m === null ? [] : [m]; });
    const targets = [...new Set(done.map((s) => s.interview_id))].flatMap((id) => { const t = titles.get(id)?.target; return t ? [t] : []; });
    const perWeek = Array.from({ length: weeks }, (_, i) => {
      const start = new Date(from.getTime() + i * 7 * DAY);
      const end = new Date(start.getTime() + 7 * DAY);
      return { weekStart: start.toISOString().slice(0, 10), completed: done.filter((s) => s.shared_at && new Date(s.shared_at) >= start && new Date(s.shared_at) < end).length };
    });
    return {
      window: { from: from.toISOString(), to: to.toISOString(), weeks },
      programmeId,
      started: sessions.filter((s) => s.started_at).length,
      completed: done.length,
      abandoned: sessions.filter((s) => s.state === "abandoned").length,
      declined: invitations.filter((i) => i.status === "declined" && new Date(i.updated_at) >= from).length,
      averageMinutes: lengths.length ? Math.round((lengths.reduce((a, b) => a + b, 0) / lengths.length) * 10) / 10 : null,
      targetMinutes: targets.length ? Math.round((targets.reduce((a, b) => a + b, 0) / targets.length) * 10) / 10 : null,
      perWeek,
      perInterview: interviews.map((i) => ({
        interviewId: i.id, title: titles.get(i.id)?.title ?? "", programmeTitle: titles.get(i.id)?.programmeTitle ?? "",
        invited: invitations.filter((x) => x.interview_id === i.id).length,
        done: invitations.filter((x) => x.interview_id === i.id && x.status === "done").length,
        inProgress: invitations.filter((x) => x.interview_id === i.id && x.status === "in_progress").length,
      })),
      sessions: sessions.slice(0, 500).map((s) => ({ interviewTitle: titles.get(s.interview_id)?.title ?? "", state: s.state, minutes: minutes(s.started_at, s.ended_at), at: new Date(s.created_at).toISOString() })),
    };
  }

  /** CSV of the per-interview table; formula cells escaped. */
  async interviewsCsv(programmeId: string | null, weeks?: number): Promise<string> {
    const data = await this.interviews(programmeId, weeks);
    const rows = [["programme", "interview", "invited", "done", "in progress"], ...data.perInterview.map((r) => [r.programmeTitle, r.title, r.invited, r.done, r.inProgress])];
    return `${rows.map((r) => r.map((c) => csvCell(c as string | number)).join(",")).join("\n")}\n`;
  }
}
