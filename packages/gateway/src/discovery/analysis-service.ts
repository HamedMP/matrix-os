import { sql } from "kysely";
import {
  aggregateFindings,
  attributionFor,
  coverageFromAnswers,
  orderTopics,
  sanitizeSessionAnalysis,
  SessionAnalysisSchema,
  type Finding,
  type InterviewDraft,
  type InterviewResults,
  type SessionAnalysis,
  type TranscriptLine,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryTrx } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";
import type { InterviewService } from "./interview-service.js";
import { interviewScript } from "./session-service.js";

export const ANALYSIS_TIMEOUT_MS = 120_000;
export const JOB_LEASE_MS = 2 * 60_000;
export const JOB_BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000] as const;
export const JOB_MAX_ATTEMPTS = 3;
export const WORKER_CONCURRENCY = 2;

/** Raised by an analysis port when the host has no AI credit (R-Errors `needs_credit`). */
export class AnalysisNeedsCreditError extends Error {
  constructor() {
    super("needs_credit");
    this.name = "AnalysisNeedsCreditError";
  }
}

/**
 * swarm-stub: WS-6 server-side `rabbits.tasks.run(rabbitId, { input, outputSchema, authorizedEffects: ["read"], timeoutMs })`
 * for Ledger. Returns raw model output; Discover sanitises it. Absent means jobs wait, visibly.
 */
export interface DiscoveryAnalysisPort {
  analyzeSession(input: {
    programmeId: string;
    interview: { title: string; goals: string[]; topics: Array<{ id: string; title: string }> };
    transcript: TranscriptLine[];
    signal: AbortSignal;
  }): Promise<unknown>;
}

export interface AnalysisServiceOptions {
  db: DiscoveryDb;
  interviews: InterviewService;
  analysis?: DiscoveryAnalysisPort | null;
  now?: () => Date;
  warn?: (event: string, error: unknown) => void;
}

/** Enqueues (or re-queues) a session's analysis inside the caller's transaction. */
export async function enqueueSessionAnalysis(trx: DiscoveryTrx, programmeId: string, sessionId: string, at: Date): Promise<void> {
  await trx
    .insertInto("discovery_jobs")
    .values({ id: newDiscoveryId("job"), programme_id: programmeId, kind: "analyze_session", target: sessionId, status: "queued", attempts: 0, run_after: at, lease_until: null, error_code: null, created_at: at, updated_at: at })
    .onConflict((oc) => oc.columns(["kind", "target"]).doUpdateSet({ status: "queued", attempts: 0, run_after: at, lease_until: null, error_code: null, updated_at: at }))
    .execute();
}

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await Promise.race([
      run(controller.signal),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("analysis_timeout")), { once: true })),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class AnalysisService {
  private readonly now: () => Date;
  private readonly warn: (event: string, error: unknown) => void;
  private running = 0;
  private timer: NodeJS.Timeout | null = null;
  private inFlight = new Set<Promise<void>>();
  private stopped = false;
  /** Recounts of one interview run one at a time in this process (the row lock covers other processes). Entries leave when settled. */
  private readonly recountChains = new Map<string, Promise<void>>();
  private revealedNames: ((interviewId: string) => Promise<Map<string, string>>) | null = null;

  /** Names people agreed to show (R12), keyed `findingKey|participantId`. */
  setRevealedNames(source: (interviewId: string) => Promise<Map<string, string>>): void {
    this.revealedNames = source;
  }

  constructor(private readonly options: AnalysisServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.warn = options.warn ?? ((event, error) => console.warn(`[discovery] ${event}`, error instanceof Error ? error.name : "UnknownError"));
  }

  get available(): boolean {
    return Boolean(this.options.analysis);
  }

  /** Starts the worker (concurrency 2). Jobs left waiting for an analyst are re-queued when one is available. */
  async start(intervalMs = 5_000): Promise<void> {
    if (this.options.analysis) {
      await this.options.db.updateTable("discovery_jobs").set({ status: "queued", updated_at: this.now() }).where("status", "=", "waiting").execute();
    }
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  async close(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([...this.inFlight]);
  }

  /** Claims runnable jobs with `FOR UPDATE SKIP LOCKED`; an expired lease is runnable again. */
  async tick(): Promise<number> {
    if (this.stopped) return 0;
    const free = WORKER_CONCURRENCY - this.running;
    if (free <= 0) return 0;
    const at = this.now();
    const claimed = await this.options.db.transaction().execute(async (trx) => {
      const ids = await sql<{ id: string }>`
        SELECT id FROM discovery_jobs
        WHERE (status = 'queued' AND run_after <= ${at}) OR (status = 'running' AND lease_until < ${at})
        ORDER BY run_after, id
        LIMIT ${free}
        FOR UPDATE SKIP LOCKED
      `.execute(trx);
      if (!ids.rows.length) return [];
      return trx
        .updateTable("discovery_jobs")
        .set((eb) => ({ status: "running", lease_until: new Date(at.getTime() + JOB_LEASE_MS), attempts: eb("attempts", "+", 1) as never, updated_at: at }))
        .where("id", "in", ids.rows.map((r) => r.id))
        .where("attempts", "<", JOB_MAX_ATTEMPTS)
        .returningAll()
        .execute();
    });
    // A lease that expired on its last attempt cannot run again: mark it failed.
    await this.options.db.updateTable("discovery_jobs").set({ status: "failed", error_code: "attempts_exhausted", lease_until: null, updated_at: at })
      .where("status", "=", "running").where("lease_until", "<", at).where("attempts", ">=", JOB_MAX_ATTEMPTS).execute();
    for (const job of claimed) {
      this.running += 1;
      const work = this.run(job.id, job.programme_id, job.target, job.attempts).finally(() => {
        this.running -= 1;
        this.inFlight.delete(work);
      });
      this.inFlight.add(work);
    }
    return claimed.length;
  }

  /** Runs every claimed job to completion (tests and the dev build's "Re-run"). */
  async drain(): Promise<void> {
    while (await this.tick()) await Promise.allSettled([...this.inFlight]);
    await Promise.allSettled([...this.inFlight]);
  }

  private async finish(jobId: string, status: "done" | "waiting" | "needs_credit" | "failed" | "queued", extra: { errorCode?: string; runAfter?: Date } = {}): Promise<void> {
    const at = this.now();
    await this.options.db.updateTable("discovery_jobs")
      .set({ status, lease_until: null, error_code: extra.errorCode ?? null, updated_at: at, ...(extra.runAfter ? { run_after: extra.runAfter } : {}), ...(status === "waiting" ? { attempts: 0 } : {}) })
      .where("id", "=", jobId).where("status", "=", "running").execute();
  }

  private async run(jobId: string, programmeId: string, sessionId: string, attempt: number): Promise<void> {
    const port = this.options.analysis;
    if (!port) return this.finish(jobId, "waiting", { errorCode: "analyst_unavailable" });
    try {
      const session = await this.options.db.selectFrom("discovery_interview_sessions").select(["id", "interview_id", "state"]).where("id", "=", sessionId).executeTakeFirst();
      // Only shared sessions are analysed; a session deleted or withdrawn since is skipped.
      if (!session || session.state !== "shared") return this.finish(jobId, "done");
      const interview = await this.options.interviews.get(programmeId, session.interview_id);
      const transcript = await this.lines(sessionId);
      const raw = await withTimeout((signal) => port.analyzeSession({
        programmeId,
        interview: { title: interview.draft.title, goals: interview.draft.goals, topics: interview.draft.topics.map((t) => ({ id: t.id, title: t.title })) },
        transcript,
        signal,
      }), ANALYSIS_TIMEOUT_MS);
      const analysis = sanitizeSessionAnalysis(raw);
      await this.serialised(session.interview_id, () => this.options.db.transaction().execute(async (trx) => {
        await trx.insertInto("discovery_session_analyses")
          .values({ session_id: sessionId, programme_id: programmeId, interview_id: session.interview_id, analysis: JSON.stringify(analysis), created_at: this.now() })
          .onConflict((oc) => oc.column("session_id").doUpdateSet({ analysis: JSON.stringify(analysis), created_at: this.now() }))
          .execute();
        await this.recount(trx, programmeId, session.interview_id);
      }));
      await this.finish(jobId, "done");
    } catch (error: unknown) {
      if (error instanceof AnalysisNeedsCreditError) return this.finish(jobId, "needs_credit", { errorCode: "needs_credit" });
      this.warn("discovery_analysis_failed", error);
      if (attempt >= JOB_MAX_ATTEMPTS) return this.finish(jobId, "failed", { errorCode: "analysis_failed" });
      return this.finish(jobId, "queued", { errorCode: "analysis_retry", runAfter: new Date(this.now().getTime() + JOB_BACKOFF_MS[attempt - 1]!) });
    }
  }

  private serialised(key: string, work: () => Promise<void>): Promise<void> {
    const previous = this.recountChains.get(key) ?? Promise.resolve();
    // Order after the previous recount whatever its outcome; its caller already saw its error.
    const next = Promise.allSettled([previous]).then(work);
    const tracked: Promise<void> = Promise.allSettled([next]).then(() => {
      if (this.recountChains.get(key) === tracked) this.recountChains.delete(key);
    });
    this.recountChains.set(key, tracked);
    return next;
  }

  private async lines(sessionId: string): Promise<TranscriptLine[]> {
    const rows = await this.options.db.selectFrom("discovery_transcript_segments").select(["seq", "speaker", "text"]).where("session_id", "=", sessionId).orderBy("seq", "asc").execute();
    return rows.map((r) => ({ seq: r.seq, speaker: r.speaker, text: r.text }));
  }

  /** Shared participants by role/team, for the R12 label on each piece of evidence. */
  private async attributions(trx: DiscoveryTrx | DiscoveryDb, programmeId: string): Promise<Map<string, string>> {
    const rows = await trx
      .selectFrom("discovery_interview_sessions as s")
      .innerJoin("discovery_participants as p", "p.id", "s.participant_id")
      .select(["s.id", "s.show_name", "p.id as pid", "p.display_name", "p.role_label", "p.team_label"])
      .where("s.programme_id", "=", programmeId)
      .where("s.state", "=", "shared")
      .execute();
    const people = new Map(rows.map((r) => [r.pid, r]));
    const out = new Map<string, string>();
    for (const row of rows) {
      const population = {
        sameRoleInTeam: [...people.values()].filter((p) => p.role_label === row.role_label && p.team_label === row.team_label).length,
        inTeam: [...people.values()].filter((p) => p.team_label === row.team_label).length,
      };
      out.set(row.id, attributionFor({ roleLabel: row.role_label, teamLabel: row.team_label, displayName: row.display_name, showName: row.show_name }, population).label);
    }
    return out;
  }

  /**
   * Rebuilds an interview's findings from every shared, analysed session in one
   * transaction. Statuses an admin set (confirmed, dropped) survive by key.
   */
  async recount(trx: DiscoveryTrx, programmeId: string, interviewId: string): Promise<void> {
    await sql`SELECT id FROM discovery_interviews WHERE id = ${interviewId} FOR UPDATE`.execute(trx);
    const analyses = await trx
      .selectFrom("discovery_session_analyses as a")
      .innerJoin("discovery_interview_sessions as s", "s.id", "a.session_id")
      .select(["a.session_id", "a.analysis"])
      .where("a.interview_id", "=", interviewId)
      .where("s.state", "=", "shared")
      .execute();
    const labels = await this.attributions(trx, programmeId);
    const inputs = [];
    for (const row of analyses) {
      const analysis = SessionAnalysisSchema.parse(typeof row.analysis === "string" ? JSON.parse(row.analysis) : row.analysis);
      const segments = await trx.selectFrom("discovery_transcript_segments").select(["seq", "speaker", "text"]).where("session_id", "=", row.session_id).orderBy("seq").execute();
      inputs.push({ sessionId: row.session_id, attribution: labels.get(row.session_id) ?? "a participant", lines: segments, findings: analysis.findings });
    }
    const aggregated = aggregateFindings(inputs);
    const previous = await trx.selectFrom("discovery_findings").select(["key", "status"]).where("interview_id", "=", interviewId).execute();
    const kept = new Map(previous.map((p) => [p.key, p.status]));
    await trx.deleteFrom("discovery_findings").where("interview_id", "=", interviewId).execute();
    const at = this.now();
    for (const finding of aggregated.slice(0, 500)) {
      const id = newDiscoveryId("finding");
      const status = kept.get(finding.key);
      await trx.insertInto("discovery_findings").values({
        id, programme_id: programmeId, interview_id: interviewId, key: finding.key.slice(0, 400), kind: finding.kind, statement: finding.statement,
        importance: finding.importance, status: status === "confirmed" || status === "dropped" ? status : "supported", mention_count: finding.sessionIds.length, revision: 1, updated_at: at,
      }).execute();
      await trx.insertInto("discovery_evidence").values(finding.evidence.slice(0, 50).map((e) => ({ finding_id: id, session_id: e.sessionId, segment_seq: e.segmentSeq, quote: e.quote }))).onConflict((oc) => oc.doNothing()).execute();
      await appendDiscoveryEvent(trx, programmeId, "finding.upserted", { findingId: id, interviewId, mentions: finding.sessionIds.length }, at);
    }
  }

  /** Re-run analysis (78.7): re-queues every shared session of the interview. */
  async rerun(programmeId: string, interviewId: string): Promise<number> {
    await this.options.interviews.get(programmeId, interviewId);
    const at = this.now();
    return this.options.db.transaction().execute(async (trx) => {
      const sessions = await trx.selectFrom("discovery_interview_sessions").select("id").where("interview_id", "=", interviewId).where("state", "=", "shared").execute();
      for (const s of sessions) await enqueueSessionAnalysis(trx, programmeId, s.id, at);
      if (sessions.length) await appendDiscoveryEvent(trx, programmeId, "job.state", { interviewId, queued: sessions.length }, at);
      return sessions.length;
    });
  }

  /** 78.7 Results: everything here comes from shared sessions only. */
  async results(programmeId: string, interviewId: string): Promise<InterviewResults> {
    const interview = await this.options.interviews.get(programmeId, interviewId);
    const db = this.options.db;
    const sessions = await db.selectFrom("discovery_interview_sessions").select(["id", "started_at", "ended_at"]).where("interview_id", "=", interviewId).where("state", "=", "shared").execute();
    const invited = Object.values(interview.counts).reduce((a, b) => a + b, 0);
    const minutes = sessions.flatMap((s) => (s.started_at && s.ended_at ? [(new Date(s.ended_at).getTime() - new Date(s.started_at).getTime()) / 60_000] : []));
    const findings = await this.findings(interviewId);
    const coverage = await this.coverage(interview.draft, sessions.map((s) => s.id));
    const jobs = sessions.length
      ? await db.selectFrom("discovery_jobs").select(["status"]).where("kind", "=", "analyze_session").where("target", "in", sessions.map((s) => s.id)).execute()
      : [];
    const has = (status: string) => jobs.some((j) => j.status === status);
    const analysed = jobs.filter((j) => j.status === "done").length;
    const pending = jobs.filter((j) => j.status !== "done" && j.status !== "failed").length;
    const status: InterviewResults["analysis"]["status"] = has("needs_credit") ? "needs_credit"
      : has("waiting") ? "waiting_for_analyst"
      : has("running") ? "running"
      : has("queued") ? "queued"
      : has("failed") ? "failed"
      : "idle";
    return {
      interviewId,
      shared: sessions.length,
      invited,
      averageMinutes: minutes.length ? Math.round((minutes.reduce((a, b) => a + b, 0) / minutes.length) * 10) / 10 : null,
      targetMinutes: interview.draft.interviewer.maxMinutes,
      findings,
      coverage,
      analysis: { status, pending, analysed },
    };
  }

  private async findings(interviewId: string): Promise<Finding[]> {
    const rows = await this.options.db.selectFrom("discovery_findings").selectAll().where("interview_id", "=", interviewId).where("status", "!=", "dropped").orderBy("importance", "asc").orderBy("mention_count", "desc").orderBy("statement").limit(500).execute();
    if (!rows.length) return [];
    const evidence = await this.options.db.selectFrom("discovery_evidence as e")
      .innerJoin("discovery_interview_sessions as s", "s.id", "e.session_id")
      .select(["e.finding_id", "e.session_id", "e.segment_seq", "e.quote", "s.participant_id"])
      .where("e.finding_id", "in", rows.map((r) => r.id)).execute();
    const programmeId = (await this.options.db.selectFrom("discovery_interviews").select("programme_id").where("id", "=", interviewId).executeTakeFirstOrThrow()).programme_id;
    const labels = await this.attributions(this.options.db, programmeId);
    const named = this.revealedNames ? await this.revealedNames(interviewId) : new Map<string, string>();
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      statement: row.statement,
      importance: row.importance,
      status: row.status,
      mentionCount: row.mention_count,
      evidence: evidence.filter((e) => e.finding_id === row.id).slice(0, 50).map((e) => ({
        sessionId: e.session_id, segmentSeq: e.segment_seq, quote: e.quote,
        attribution: named.get(`${row.key}|${e.participant_id}`) ?? labels.get(e.session_id) ?? "a participant",
      })),
    }));
  }

  /** Per topic: how many shared sessions covered it fully, partly or not at all (analysis first, answers otherwise). */
  private async coverage(draft: InterviewDraft, sessionIds: string[]): Promise<InterviewResults["coverage"]> {
    const topics = orderTopics(draft.topics);
    const asked = new Map<string, number>();
    for (const q of interviewScript(draft)) asked.set(q.topicId, (asked.get(q.topicId) ?? 0) + 1);
    const rows = topics.map((t) => ({ topicId: t.id, title: t.title, required: t.required, full: 0, partial: 0, notCovered: 0 }));
    if (!sessionIds.length) return rows;
    const [answers, analyses] = await Promise.all([
      this.options.db.selectFrom("discovery_transcript_segments").select(["session_id", "topic_id"]).where("session_id", "in", sessionIds).where("speaker", "=", "respondent").execute(),
      this.options.db.selectFrom("discovery_session_analyses").select(["session_id", "analysis"]).where("session_id", "in", sessionIds).execute(),
    ]);
    const analysisBySession = new Map<string, SessionAnalysis>(analyses.map((a) => [a.session_id, SessionAnalysisSchema.parse(typeof a.analysis === "string" ? JSON.parse(a.analysis) : a.analysis)]));
    for (const sessionId of sessionIds) {
      const answered = new Map<string, number>();
      for (const a of answers) if (a.session_id === sessionId && a.topic_id) answered.set(a.topic_id, (answered.get(a.topic_id) ?? 0) + 1);
      const fromAnalysis = new Map((analysisBySession.get(sessionId)?.topicsCovered ?? []).map((t) => [t.topicId, t.coverage]));
      for (const row of rows) {
        const level = fromAnalysis.get(row.topicId) ?? coverageFromAnswers(asked, answered, row.topicId);
        if (level === "full") row.full += 1;
        else if (level === "partial") row.partial += 1;
        else row.notCovered += 1;
      }
    }
    return rows;
  }
}

export { DiscoveryError };
