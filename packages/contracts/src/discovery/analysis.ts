import { z } from "zod/v4";
import { FindingIdSchema, SessionIdSchema } from "./ids.js";

/**
 * Analysis shapes ported from finna `ExtractedInterviewData` (apps/api/src/db/schema.ts:1397-1487)
 * without `sentiment` and `demo`. People become role labels, never names. Nothing here
 * classifies emotion, sentiment, mood or personality (EU AI Act Art. 5(1)(f)).
 */
export const ANALYSIS_LIMITS = {
  findingsPerSession: 40,
  evidencePerFinding: 10,
  statementMax: 300,
  quoteMax: 500,
  summaryMax: 2_000,
  processesMax: 10,
  findingsPerPage: 500,
} as const;

/** R8 note kinds ("Captured so far"); 78.6 adds Opinion. */
export const FINDING_KINDS = ["step", "exception", "tool", "wait", "unwritten_rule", "opinion"] as const;
export const FindingKindSchema = z.enum(FINDING_KINDS);
export type FindingKind = z.infer<typeof FindingKindSchema>;

export const FINDING_KIND_LABELS: Record<FindingKind, string> = {
  step: "Step",
  exception: "Exception",
  tool: "Tool",
  wait: "Wait",
  unwritten_rule: "Unwritten rule",
  opinion: "Opinion",
};

export const CoverageLevelSchema = z.enum(["full", "partial", "not_covered"]);
export type CoverageLevel = z.infer<typeof CoverageLevelSchema>;

/** Field names that would classify a person's inner state. A contract test rejects any schema key matching it. */
export const FORBIDDEN_AFFECT_FIELD = /(sentiment|emotion|mood|feeling|personality|affect|tone_of_voice|stress)/i;

/** Evidence pointer into one session's transcript (model output). */
export const AnalysisEvidenceRefSchema = z.object({
  segmentSeq: z.number().int().positive().optional(),
  quote: z.string().max(ANALYSIS_LIMITS.quoteMax).optional(),
});
export type AnalysisEvidenceRef = z.infer<typeof AnalysisEvidenceRefSchema>;

export const AnalysisFindingSchema = z.object({
  statement: z.string().trim().min(1).max(ANALYSIS_LIMITS.statementMax),
  kind: FindingKindSchema,
  importance: z.enum(["key", "supporting"]).catch("supporting"),
  evidence: z.array(AnalysisEvidenceRefSchema).max(ANALYSIS_LIMITS.evidencePerFinding),
});
export type AnalysisFinding = z.infer<typeof AnalysisFindingSchema>;

export const AnalysisProcessSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500),
  frequency: z.enum(["daily", "weekly", "monthly", "occasionally"]).optional(),
  /** Role labels only ("AP clerk"); never a person's name. */
  roles: z.array(z.string().max(60)).max(10).default([]),
  tools: z.array(z.string().max(60)).max(20).default([]),
  automationPotential: z.enum(["high", "medium", "low"]).optional(),
});

/** One session's analysis, after sanitising the model output. */
export const SessionAnalysisSchema = z.strictObject({
  summary: z.string().max(ANALYSIS_LIMITS.summaryMax),
  topicsCovered: z.array(z.strictObject({ topicId: z.string().max(32), coverage: CoverageLevelSchema })).max(12),
  findings: z.array(AnalysisFindingSchema.strict()).max(ANALYSIS_LIMITS.findingsPerSession),
  processes: z.array(AnalysisProcessSchema.strict()).max(ANALYSIS_LIMITS.processesMax),
});
export type SessionAnalysis = z.infer<typeof SessionAnalysisSchema>;

export const FindingStatusSchema = z.enum(["supported", "disputed", "confirmed", "dropped"]);

/** An evidence chip on a finding: names its kind and the R12 label, never identity. */
export const FindingEvidenceSchema = z.strictObject({
  sessionId: SessionIdSchema,
  segmentSeq: z.number().int().positive(),
  quote: z.string().max(ANALYSIS_LIMITS.quoteMax),
  attribution: z.string().max(160),
});

/** `FindingSchema` from the spec contracts: attribution `{ kind, label }`, never raw identity. */
export const FindingSchema = z.strictObject({
  id: FindingIdSchema,
  kind: FindingKindSchema,
  statement: z.string().max(ANALYSIS_LIMITS.statementMax),
  importance: z.enum(["key", "supporting"]),
  status: FindingStatusSchema,
  mentionCount: z.number().int().nonnegative(),
  evidence: z.array(FindingEvidenceSchema).max(50),
});
export type Finding = z.infer<typeof FindingSchema>;

export const TopicCoverageRowSchema = z.strictObject({
  topicId: z.string().max(32),
  title: z.string().max(120),
  required: z.boolean(),
  full: z.number().int().nonnegative(),
  partial: z.number().int().nonnegative(),
  notCovered: z.number().int().nonnegative(),
});

export const AnalysisStatusSchema = z.enum(["idle", "queued", "running", "waiting_for_analyst", "needs_credit", "failed"]);

/** 78.7 Results for one interview. Built from shared sessions only. */
export const InterviewResultsSchema = z.strictObject({
  interviewId: z.string().max(40),
  shared: z.number().int().nonnegative(),
  invited: z.number().int().nonnegative(),
  averageMinutes: z.number().nonnegative().nullable(),
  targetMinutes: z.number().int().positive(),
  findings: z.array(FindingSchema).max(ANALYSIS_LIMITS.findingsPerPage),
  coverage: z.array(TopicCoverageRowSchema).max(12),
  analysis: z.strictObject({ status: AnalysisStatusSchema, pending: z.number().int().nonnegative(), analysed: z.number().int().nonnegative() }),
});
export type InterviewResults = z.infer<typeof InterviewResultsSchema>;

/**
 * Sanitises raw model output into a `SessionAnalysis` (port of finna `sanitizeFindings`):
 * unknown keys, including any affect field, are dropped; invalid items are skipped, not fatal.
 */
export function sanitizeSessionAnalysis(value: unknown): SessionAnalysis {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const list = (input: unknown) => (Array.isArray(input) ? input : []);
  const findings = list(record.findings).flatMap((raw) => {
    const parsed = AnalysisFindingSchema.safeParse(raw);
    return parsed.success ? [{ ...parsed.data, evidence: parsed.data.evidence.filter((e) => e.segmentSeq !== undefined || (e.quote && e.quote.trim())) }] : [];
  });
  const processes = list(record.processes).flatMap((raw) => {
    const parsed = AnalysisProcessSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
  const topicsCovered = list(record.topicsCovered).flatMap((raw) => {
    const parsed = z.object({ topicId: z.string().max(32), coverage: CoverageLevelSchema }).safeParse(raw);
    return parsed.success ? [{ topicId: parsed.data.topicId, coverage: parsed.data.coverage }] : [];
  });
  return SessionAnalysisSchema.parse({
    summary: typeof record.summary === "string" ? record.summary.slice(0, ANALYSIS_LIMITS.summaryMax) : "",
    topicsCovered: topicsCovered.slice(0, 12),
    findings: findings.slice(0, ANALYSIS_LIMITS.findingsPerSession).map((f) => ({ statement: f.statement, kind: f.kind, importance: f.importance, evidence: f.evidence.slice(0, ANALYSIS_LIMITS.evidencePerFinding) })),
    processes: processes.slice(0, ANALYSIS_LIMITS.processesMax).map((p) => ({ name: p.name, description: p.description, ...(p.frequency ? { frequency: p.frequency } : {}), roles: p.roles, tools: p.tools, ...(p.automationPotential ? { automationPotential: p.automationPotential } : {}) })),
  });
}

/** Lowercased, quote-normalised, whitespace-collapsed text (finna `normalize`). */
export function normalizeText(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export interface TranscriptLine {
  seq: number;
  speaker: "interviewer" | "respondent";
  text: string;
}

/**
 * Resolves an evidence pointer to one of the respondent's own lines (port of finna
 * `resolveEvidence`): by sequence number, else by locating the quote. Returns null
 * when it points at nothing the person said, so the claim cannot stand on it.
 */
export function resolveEvidence(ref: AnalysisEvidenceRef, lines: readonly TranscriptLine[]): { segmentSeq: number; quote: string } | null {
  let line = ref.segmentSeq !== undefined ? lines.find((l) => l.seq === ref.segmentSeq && l.speaker === "respondent") : undefined;
  if (!line && ref.quote) {
    const probe = normalizeText(ref.quote).replace(/[.…]+$/, "").slice(0, 80);
    if (probe) line = lines.find((l) => l.speaker === "respondent" && normalizeText(l.text).includes(probe));
  }
  if (!line) return null;
  const quote = ref.quote && normalizeText(line.text).includes(normalizeText(ref.quote).replace(/[.…]+$/, "").slice(0, 80)) ? ref.quote : line.text;
  return { segmentSeq: line.seq, quote: quote.slice(0, ANALYSIS_LIMITS.quoteMax) };
}

export interface SessionFindingsInput {
  sessionId: string;
  attribution: string;
  lines: readonly TranscriptLine[];
  findings: readonly AnalysisFinding[];
}

export interface AggregatedFinding {
  key: string;
  kind: FindingKind;
  statement: string;
  importance: "key" | "supporting";
  sessionIds: string[];
  evidence: Array<{ sessionId: string; segmentSeq: number; quote: string; attribution: string }>;
}

/**
 * Merges findings across sessions (port of finna `aggregateFindings`): the same
 * statement and kind is one finding whose mention count is the number of
 * sessions that support it. A finding with no resolvable evidence is dropped
 * ("evidence on every claim"). Key findings first, then by mentions.
 */
export function aggregateFindings(sessions: readonly SessionFindingsInput[]): AggregatedFinding[] {
  const byKey = new Map<string, AggregatedFinding>();
  for (const session of sessions) {
    for (const finding of session.findings) {
      const evidence = finding.evidence.flatMap((ref) => {
        const resolved = resolveEvidence(ref, session.lines);
        return resolved ? [{ sessionId: session.sessionId, ...resolved, attribution: session.attribution }] : [];
      });
      if (!evidence.length) continue;
      const key = `${finding.kind}|${normalizeText(finding.statement)}`;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, { key, kind: finding.kind, statement: finding.statement, importance: finding.importance, sessionIds: [session.sessionId], evidence });
        continue;
      }
      if (!existing.sessionIds.includes(session.sessionId)) existing.sessionIds.push(session.sessionId);
      if (finding.importance === "key") existing.importance = "key";
      for (const item of evidence) if (!existing.evidence.some((e) => e.sessionId === item.sessionId && e.segmentSeq === item.segmentSeq)) existing.evidence.push(item);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.importance !== b.importance ? (a.importance === "key" ? -1 : 1) : b.sessionIds.length - a.sessionIds.length || a.statement.localeCompare(b.statement),
  );
}

/** Topic coverage from what people actually answered, when no analysis says otherwise. */
export function coverageFromAnswers(questionsPerTopic: ReadonlyMap<string, number>, answeredPerTopic: ReadonlyMap<string, number>, topicId: string): CoverageLevel {
  const asked = questionsPerTopic.get(topicId) ?? 0;
  const answered = answeredPerTopic.get(topicId) ?? 0;
  if (asked === 0 || answered === 0) return "not_covered";
  return answered >= asked ? "full" : "partial";
}

/** R13 interview analytics (78.8): counts only; session rows carry status, never content. */
export const InterviewAnalyticsSchema = z.strictObject({
  window: z.strictObject({ from: z.iso.datetime(), to: z.iso.datetime(), weeks: z.number().int().positive() }),
  programmeId: z.string().nullable(),
  started: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  abandoned: z.number().int().nonnegative(),
  declined: z.number().int().nonnegative(),
  averageMinutes: z.number().nonnegative().nullable(),
  targetMinutes: z.number().nonnegative().nullable(),
  perWeek: z.array(z.strictObject({ weekStart: z.iso.date(), completed: z.number().int().nonnegative() })).max(26),
  perInterview: z.array(z.strictObject({ interviewId: z.string(), title: z.string().max(120), programmeTitle: z.string().max(120), invited: z.number().int().nonnegative(), done: z.number().int().nonnegative(), inProgress: z.number().int().nonnegative() })).max(500),
  sessions: z.array(z.strictObject({ interviewTitle: z.string().max(120), state: z.string().max(20), minutes: z.number().int().nonnegative().nullable(), at: z.iso.datetime() })).max(500),
});
export type InterviewAnalytics = z.infer<typeof InterviewAnalyticsSchema>;
export const ANALYTICS_DEFAULT_WEEKS = 6;
