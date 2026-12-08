import { sql } from "kysely";
import { lockDiscoveryProgramme } from "./interview-service.js";
import {
  compareReports,
  MATURITY_AREA_LABELS,
  MATURITY_AREAS,
  MATURITY_LEVEL_LABELS,
  ReportSnapshotSchema,
  type ReportCompare,
  type ReportSnapshot,
} from "@matrix-os/contracts/discovery";
import type { AdoptionService } from "./adoption-service.js";
import type { DiscoveryDb } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import type { OverviewService } from "./overview-service.js";
import { renderTextPdf, type PdfBlock } from "./pdf/text-pdf.js";

export const REPORT_VERSIONS_MAX = 200;

/** R32: versioned, immutable report snapshots, their compare and their PDF. */
export class ReportService {
  private readonly now: () => Date;
  /** One pending create chain per programme; entries are removed when the chain settles. */
  private readonly creating = new Map<string, Promise<void>>();
  constructor(private readonly db: DiscoveryDb, private readonly overview: OverviewService, private readonly adoption: AdoptionService, now?: () => Date) {
    this.now = now ?? (() => new Date());
  }

  private async build(programmeId: string, version: number, at: Date): Promise<ReportSnapshot> {
    const [overview, maturity, findings, shared] = await Promise.all([
      this.overview.overview(programmeId),
      this.adoption.maturity(programmeId),
      this.db.selectFrom("discovery_findings").select(["key", "statement", "mention_count"]).where("programme_id", "=", programmeId).where("importance", "=", "key").where("status", "!=", "dropped").orderBy("mention_count", "desc").orderBy("key").limit(10).execute(),
      this.db.selectFrom("discovery_interview_sessions").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "=", programmeId).where("state", "=", "shared").executeTakeFirstOrThrow(),
    ]);
    const nextSteps = [
      ...overview.topOpportunities.map((o) => `Pilot: ${o.title}`.slice(0, 240)),
      ...maturity.nextActions,
    ].slice(0, 10);
    return ReportSnapshotSchema.parse({
      programmeId,
      title: overview.programme.title,
      version,
      createdAt: at.toISOString(),
      participants: Number(shared.n),
      summary: {
        stats: overview.stats.map((s) => ({ label: s.label, value: s.value })),
        coverage: overview.coverage.map((c) => ({ team: c.team, done: c.done, invited: c.invited })),
        keyFindings: findings.map((f) => ({ key: f.key, statement: f.statement, mentions: f.mention_count })),
      },
      maturity: maturity.scores && maturity.overall !== null && maturity.level !== null ? { overall: maturity.overall, level: maturity.level, scores: maturity.scores } : null,
      nextSteps,
    });
  }

  /**
   * The next version is taken under a lock on the programme row, so two concurrent creates
   * get distinct versions; creates for one programme are also serialised in-process. The
   * snapshot is read before the transaction so no query runs outside it while it is open.
   */
  async create(programmeId: string, actorId: string): Promise<ReportSnapshot> {
    const previous = this.creating.get(programmeId) ?? Promise.resolve();
    const run = previous.then(() => this.createNow(programmeId, actorId), () => this.createNow(programmeId, actorId));
    const settled = run.then(() => undefined, () => undefined);
    this.creating.set(programmeId, settled);
    void settled.then(() => { if (this.creating.get(programmeId) === settled) this.creating.delete(programmeId); });
    return run;
  }

  private async createNow(programmeId: string, actorId: string): Promise<ReportSnapshot> {
    const at = this.now();
    const draft = await this.build(programmeId, 1, at);
    return this.db.transaction().execute(async (trx) => {
      await lockDiscoveryProgramme(trx, programmeId);
      const last = await trx.selectFrom("discovery_reports").select((eb) => eb.fn.max("version").as("v")).where("programme_id", "=", programmeId).executeTakeFirst();
      const version = Number(last?.v ?? 0) + 1;
      if (version > REPORT_VERSIONS_MAX) throw new DiscoveryError("discovery_capacity");
      const snapshot: ReportSnapshot = { ...draft, version };
      await trx.insertInto("discovery_reports").values({ programme_id: programmeId, version, snapshot: JSON.stringify(snapshot), participants: snapshot.participants, created_by: actorId.slice(0, 200), created_at: at }).execute();
      await appendDiscoveryEvent(trx, programmeId, "programme.updated", { reportVersion: version }, at);
      return snapshot;
    });
  }

  async list(programmeId: string) {
    const rows = await this.db.selectFrom("discovery_reports").select(["version", "created_at", "participants"]).where("programme_id", "=", programmeId).orderBy("version", "desc").limit(REPORT_VERSIONS_MAX).execute();
    return rows.map((r) => ({ version: r.version, createdAt: new Date(r.created_at).toISOString(), participants: r.participants }));
  }

  async get(programmeId: string, version: number): Promise<ReportSnapshot> {
    const row = await this.db.selectFrom("discovery_reports").select("snapshot").where("programme_id", "=", programmeId).where("version", "=", version).executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return ReportSnapshotSchema.parse(typeof row.snapshot === "string" ? JSON.parse(row.snapshot) : row.snapshot);
  }

  async compare(programmeId: string, version: number): Promise<ReportCompare> {
    const current = await this.get(programmeId, version);
    const previous = version > 1 ? await this.get(programmeId, version - 1).catch((error: unknown) => {
      if (error instanceof DiscoveryError && error.code === "not_found") return null;
      throw error;
    }) : null;
    return compareReports(current, previous);
  }

  async pdf(programmeId: string, version: number): Promise<{ bytes: Buffer; filename: string }> {
    const snapshot = await this.get(programmeId, version);
    return { bytes: renderTextPdf(reportBlocks(snapshot), `${snapshot.title} · report v${snapshot.version}`), filename: `discovery-report-v${snapshot.version}.pdf` };
  }
}

/** Sections outline (78.26): Summary, Maturity, Next steps. */
export function reportBlocks(s: ReportSnapshot): PdfBlock[] {
  const blocks: PdfBlock[] = [
    { kind: "h1", text: s.title },
    { kind: "muted", text: `Report v${s.version} · ${s.createdAt.slice(0, 10)} · ${s.participants} ${s.participants === 1 ? "participant" : "participants"}` },
    { kind: "h2", text: "Summary" },
    ...s.summary.stats.map((st): PdfBlock => ({ kind: "li", text: `${st.label}: ${st.value}` })),
  ];
  if (s.summary.coverage.length) blocks.push({ kind: "p", text: "Coverage by team" }, ...s.summary.coverage.map((c): PdfBlock => ({ kind: "li", text: `${c.team}: ${c.done} of ${c.invited} done` })));
  blocks.push({ kind: "p", text: "Key findings" });
  if (s.summary.keyFindings.length) blocks.push(...s.summary.keyFindings.map((f): PdfBlock => ({ kind: "li", text: `${f.statement} (${f.mentions} ${f.mentions === 1 ? "mention" : "mentions"})` })));
  else blocks.push({ kind: "muted", text: "No shared findings yet." });
  blocks.push({ kind: "h2", text: "Maturity" });
  if (s.maturity) {
    blocks.push({ kind: "p", text: `${s.maturity.overall.toFixed(1)} / 5 · Level ${s.maturity.level} ${MATURITY_LEVEL_LABELS[s.maturity.level as keyof typeof MATURITY_LEVEL_LABELS]}` });
    blocks.push(...MATURITY_AREAS.map((a): PdfBlock => ({ kind: "li", text: `${MATURITY_AREA_LABELS[a]}: ${s.maturity!.scores[a].toFixed(1)}` })));
  } else blocks.push({ kind: "muted", text: "No readiness answers yet." });
  blocks.push({ kind: "h2", text: "Next steps" });
  if (s.nextSteps.length) blocks.push(...s.nextSteps.map((n): PdfBlock => ({ kind: "li", text: n })));
  else blocks.push({ kind: "muted", text: "No next steps yet." });
  return blocks;
}
