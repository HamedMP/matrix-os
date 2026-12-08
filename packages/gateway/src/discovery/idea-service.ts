import type { Selectable } from "kysely";
import {
  IdeaInputSchema,
  isQuickWin,
  rankIdeas,
  type Idea,
  type IdeaInput,
  type IdeaSources,
  type IdeaStatus,
  type Project,
  type ProjectStage,
  sourceCount,
  type TopOpportunity,
} from "@matrix-os/contracts/discovery";
import type { DiscoveryDb, DiscoveryIdeasTable } from "./database.js";
import { DiscoveryError } from "./errors.js";
import { appendDiscoveryEvent } from "./events.js";
import { newDiscoveryId } from "./ids.js";

type Row = Selectable<DiscoveryIdeasTable>;
const EMPTY: IdeaSources = { interviews: 0, captures: 0, logs: 0, sops: 0, responses: 0 };
const LEVEL: Record<number, "low" | "medium" | "high"> = { 1: "low", 2: "medium", 3: "high" };

/** Opportunities and ideas (spec 2790 R25, R26). Sources are counted from the evidence behind linked findings. */
export class IdeaService {
  private readonly now: () => Date;
  constructor(private readonly db: DiscoveryDb, now?: () => Date) {
    this.now = now ?? (() => new Date());
  }

  private parse(row: Row): IdeaInput {
    return IdeaInputSchema.parse(typeof row.input === "string" ? JSON.parse(row.input) : row.input);
  }

  /** Distinct shared interviews behind each idea's findings (captures, logs, SOPs and responses join with their layers). */
  private async sources(rows: Array<{ id: string; input: IdeaInput }>): Promise<Map<string, IdeaSources>> {
    const findingIds = [...new Set(rows.flatMap((r) => r.input.findingIds))];
    const out = new Map(rows.map((r) => [r.id, { ...EMPTY }]));
    if (!findingIds.length) return out;
    const evidence = await this.db.selectFrom("discovery_evidence as e")
      .innerJoin("discovery_interview_sessions as s", "s.id", "e.session_id")
      .select(["e.finding_id", "e.session_id"]).where("e.finding_id", "in", findingIds).where("s.state", "=", "shared").execute();
    for (const r of rows) {
      const sessions = new Set(evidence.filter((e) => r.input.findingIds.includes(e.finding_id)).map((e) => e.session_id));
      out.set(r.id, { ...EMPTY, interviews: sessions.size });
    }
    return out;
  }

  private async views(rows: Row[]): Promise<Idea[]> {
    const parsed = rows.map((r) => ({ row: r, id: r.id, input: this.parse(r) }));
    const sources = await this.sources(parsed);
    return parsed.map(({ row, input }) => ({
      id: row.id, programmeId: row.programme_id, status: row.status, declineReason: row.decline_reason,
      foundBy: { kind: row.found_by_kind, name: row.found_by_name }, revision: Number(row.revision),
      sources: sources.get(row.id) ?? { ...EMPTY }, createdAt: new Date(row.created_at).toISOString(), input,
    }));
  }

  async list(programmeId: string): Promise<Idea[]> {
    const rows = await this.db.selectFrom("discovery_ideas").selectAll().where("programme_id", "=", programmeId).orderBy("created_at", "desc").limit(500).execute();
    return rankIdeas(await this.views(rows));
  }

  async get(programmeId: string, id: string): Promise<Idea> {
    const row = await this.db.selectFrom("discovery_ideas").selectAll().where("id", "=", id).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!row) throw new DiscoveryError("not_found");
    return (await this.views([row]))[0]!;
  }

  private async assertFindings(programmeId: string, findingIds: readonly string[]): Promise<void> {
    if (!findingIds.length) return;
    const found = await this.db.selectFrom("discovery_findings").select("id").where("programme_id", "=", programmeId).where("id", "in", [...findingIds]).execute();
    if (found.length !== new Set(findingIds).size) throw new DiscoveryError("invalid_request");
  }

  async create(programmeId: string, actorId: string, input: IdeaInput, foundBy: { kind: "rabbit" | "person"; name: string }): Promise<Idea> {
    const parsed = IdeaInputSchema.parse(input);
    await this.assertFindings(programmeId, parsed.findingIds);
    const id = newDiscoveryId("idea");
    const at = this.now();
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto("discovery_ideas").values({ id, programme_id: programmeId, status: "open", decline_reason: null, found_by_kind: foundBy.kind, found_by_name: foundBy.name.slice(0, 60) || "Someone", input: JSON.stringify(parsed), revision: 1, created_by: actorId, created_at: at, updated_at: at }).execute();
      await appendDiscoveryEvent(trx, programmeId, "idea.changed", { ideaId: id, status: "open", revision: 1 }, at);
    });
    return this.get(programmeId, id);
  }

  /** "Make it an idea" from a finding: its statement becomes the title, the finding its evidence. */
  async fromFinding(programmeId: string, actorId: string, findingId: string, foundBy: string): Promise<Idea> {
    const finding = await this.db.selectFrom("discovery_findings").select(["statement", "importance"]).where("id", "=", findingId).where("programme_id", "=", programmeId).executeTakeFirst();
    if (!finding) throw new DiscoveryError("not_found");
    return this.create(programmeId, actorId, {
      title: finding.statement.slice(0, 160), problem: "", teams: [], impact: finding.importance === "key" ? 3 : 2, effort: 2,
      hoursPerWeek: null, valuePerYear: null, setupCost: null, risks: [], assumption: "", findingIds: [findingId],
    }, { kind: "person", name: foundBy });
  }

  private async write(programmeId: string, id: string, baseRevision: number, patch: { input?: IdeaInput; status?: IdeaStatus; declineReason?: string | null }): Promise<Idea> {
    const at = this.now();
    const ok = await this.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("discovery_ideas")
        .set((eb) => ({
          ...(patch.input ? { input: JSON.stringify(patch.input) } : {}),
          ...(patch.status ? { status: patch.status, decline_reason: patch.declineReason ?? null } : {}),
          revision: eb("revision", "+", 1) as never, updated_at: at,
        }))
        .where("id", "=", id).where("programme_id", "=", programmeId).where("revision", "=", String(baseRevision))
        .returning(["revision", "status"]).executeTakeFirst();
      if (!row) return false;
      // An idea becoming a project gets its board card in the same transaction (R27).
      if (patch.status === "project") {
        await trx.insertInto("discovery_projects").values({ idea_id: id, programme_id: programmeId, stage: "discovery", revision: 1, updated_at: at })
          .onConflict((oc) => oc.column("idea_id").doNothing()).execute();
      }
      await appendDiscoveryEvent(trx, programmeId, "idea.changed", { ideaId: id, status: row.status, revision: Number(row.revision) }, at);
      return true;
    });
    if (!ok) throw new DiscoveryError("revision_conflict", { current: await this.get(programmeId, id) });
    return this.get(programmeId, id);
  }

  async update(programmeId: string, id: string, baseRevision: number, input: IdeaInput): Promise<Idea> {
    const parsed = IdeaInputSchema.parse(input);
    await this.assertFindings(programmeId, parsed.findingIds);
    return this.write(programmeId, id, baseRevision, { input: parsed });
  }

  /** R26 status changes, revision-checked in the UPDATE; a decline needs a reason. */
  setStatus(programmeId: string, id: string, baseRevision: number, status: IdeaStatus, reason?: string): Promise<Idea> {
    return this.write(programmeId, id, baseRevision, { status, declineReason: status === "declined" ? reason ?? null : null });
  }

  /** Overview source (R2): open ideas, quick wins, and the top 4 by rank. */
  async overview(programmeId: string): Promise<{ total: number; quickWins: number; top: TopOpportunity[] }> {
    const live = (await this.list(programmeId)).filter((i) => i.status !== "declined");
    const top = live.slice(0, 4).map((idea, index): TopOpportunity => ({
      id: idea.id, rank: index + 1, title: idea.input.title, teams: idea.input.teams.slice(0, 20),
      sources: (["interviews", "captures", "logs", "sops", "responses"] as const).flatMap((k) => idea.sources[k] > 0 ? [{ kind: k === "logs" ? "erp_events" as const : k, count: idea.sources[k] }] : []),
      impact: LEVEL[idea.input.impact]!, effort: LEVEL[idea.input.effort]!, hoursPerWeek: idea.input.hoursPerWeek,
      href: { view: "opportunities", programmeId, filter: { idea: idea.id } },
    }));
    return { total: live.length, quickWins: live.filter((i) => isQuickWin(i.input)).length, top };
  }

  /** R27 board: projects with their idea's title, teams and evidence count. */
  async projects(programmeId: string): Promise<Project[]> {
    const rows = await this.db.selectFrom("discovery_projects").selectAll().where("programme_id", "=", programmeId).limit(500).execute();
    if (!rows.length) return [];
    const ideas = await this.views(await this.db.selectFrom("discovery_ideas").selectAll().where("id", "in", rows.map((r) => r.idea_id)).execute());
    const byId = new Map(ideas.map((i) => [i.id, i]));
    return rows.flatMap((r) => {
      const idea = byId.get(r.idea_id);
      if (!idea || idea.status !== "project") return [];
      return [{ ideaId: r.idea_id, title: idea.input.title, teams: idea.input.teams, stage: r.stage, revision: Number(r.revision), evidence: sourceCount(idea.sources), worker: null }];
    });
  }

  /** A move is revision-checked in the UPDATE: of two concurrent moves from the same base, one wins. */
  async moveProject(programmeId: string, ideaId: string, baseRevision: number, stage: ProjectStage): Promise<Project> {
    const at = this.now();
    const ok = await this.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("discovery_projects")
        .set((eb) => ({ stage, revision: eb("revision", "+", 1) as never, updated_at: at }))
        .where("idea_id", "=", ideaId).where("programme_id", "=", programmeId).where("revision", "=", String(baseRevision))
        .returning("revision").executeTakeFirst();
      if (!row) return false;
      await appendDiscoveryEvent(trx, programmeId, "project.moved", { ideaId, stage, revision: Number(row.revision) }, at);
      return true;
    });
    const current = (await this.projects(programmeId)).find((p) => p.ideaId === ideaId);
    if (!current) throw new DiscoveryError("not_found");
    if (!ok) throw new DiscoveryError("revision_conflict", { current });
    return current;
  }

  async countAll(programmeIds: string[]): Promise<number> {
    if (!programmeIds.length) return 0;
    const row = await this.db.selectFrom("discovery_ideas").select((eb) => eb.fn.countAll<string>().as("n")).where("programme_id", "in", programmeIds).where("status", "!=", "declined").executeTakeFirstOrThrow();
    return Number(row.n);
  }
}
