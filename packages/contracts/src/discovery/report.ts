import { z } from "zod/v4";
import { MaturityScoresSchema } from "./adoption.js";
import { ProgrammeIdSchema } from "./ids.js";

/** R32: an immutable snapshot of the live programme. Labels and counts only; no names, no raw answers. */
export const ReportSnapshotSchema = z.strictObject({
  programmeId: ProgrammeIdSchema,
  title: z.string().max(160),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  participants: z.number().int().nonnegative(),
  summary: z.strictObject({
    stats: z.array(z.strictObject({ label: z.string().max(40), value: z.number().int().nonnegative() })).max(10),
    coverage: z.array(z.strictObject({ team: z.string().max(60), done: z.number().int().nonnegative(), invited: z.number().int().nonnegative() })).max(20),
    keyFindings: z.array(z.strictObject({ key: z.string().max(400), statement: z.string().max(300), mentions: z.number().int().nonnegative() })).max(10),
  }),
  maturity: z.strictObject({ overall: z.number().min(0).max(5), level: z.number().int().min(1).max(5), scores: MaturityScoresSchema }).nullable(),
  nextSteps: z.array(z.string().max(240)).max(10),
});
export type ReportSnapshot = z.infer<typeof ReportSnapshotSchema>;

export const ReportVersionSchema = z.strictObject({ version: z.number().int().positive(), createdAt: z.iso.datetime(), participants: z.number().int().nonnegative() });
export const ReportVersionListSchema = z.strictObject({ items: z.array(ReportVersionSchema).max(200) });

export const ReportCompareSchema = z.strictObject({
  version: z.number().int().positive(),
  previous: z.number().int().positive().nullable(),
  changes: z.array(z.strictObject({ label: z.string().max(80), before: z.string().max(80), after: z.string().max(80) })).max(40),
  newFindings: z.array(z.string().max(300)).max(10),
  droppedFindings: z.array(z.string().max(300)).max(10),
});
export type ReportCompare = z.infer<typeof ReportCompareSchema>;

/** What changed between two snapshots: stats, participants, maturity and key findings. */
export function compareReports(current: ReportSnapshot, previous: ReportSnapshot | null): ReportCompare {
  if (!previous) return { version: current.version, previous: null, changes: [], newFindings: [], droppedFindings: [] };
  const changes: ReportCompare["changes"] = [];
  const push = (label: string, before: string, after: string) => { if (before !== after) changes.push({ label, before, after }); };
  push("Participants", String(previous.participants), String(current.participants));
  const before = new Map(previous.summary.stats.map((s) => [s.label, s.value]));
  for (const s of current.summary.stats) push(s.label, String(before.get(s.label) ?? "—"), String(s.value));
  push("Maturity", previous.maturity ? previous.maturity.overall.toFixed(1) : "—", current.maturity ? current.maturity.overall.toFixed(1) : "—");
  const prevKeys = new Set(previous.summary.keyFindings.map((f) => f.key));
  const curKeys = new Set(current.summary.keyFindings.map((f) => f.key));
  return {
    version: current.version,
    previous: previous.version,
    changes: changes.slice(0, 40),
    newFindings: current.summary.keyFindings.filter((f) => !prevKeys.has(f.key)).map((f) => f.statement),
    droppedFindings: previous.summary.keyFindings.filter((f) => !curKeys.has(f.key)).map((f) => f.statement),
  };
}
