import {
  programmeWeek,
  type CoverageRow,
  type CoverageStatus,
  type DiscoveryCounts,
  type OverviewNeed,
  type OverviewStat,
  type ProgrammeOverview,
  type TopOpportunity,
} from "@matrix-os/contracts/discovery";
import type { ProgrammeService } from "./programme-service.js";

export interface TeamCounts {
  invited: number;
  done: number;
  captures: number;
  sops: number;
}

/**
 * What each later layer contributes to home. Every source answers for one
 * programme; a layer that has not shipped yet contributes nothing (empty), so
 * home shows the 78.35 empty state instead of an invented number.
 */
export interface OverviewSources {
  /**
   * `done` is named completions plus hidden-name ones counted in groups of at least three
   * (SessionService.discloseCompletions). It must come from one snapshot with `byTeam`, may
   * exceed the sum of the team rows, and must not carry an exact count of uncounted shares.
   */
  interviews?(programmeId: string): Promise<{ done: number; invited: number; byTeam: Record<string, { invited: number; done: number }> }>;
  responses?(programmeId: string): Promise<{ total: number; open: number }>;
  captures?(programmeId: string): Promise<{ total: number; hours: number; byTeam: Record<string, number> }>;
  processes?(programmeId: string): Promise<{ total: number; endToEnd: number }>;
  sops?(programmeId: string): Promise<{ byTeam: Record<string, number> }>;
  opportunities?(programmeId: string): Promise<{ total: number; quickWins: number; top: TopOpportunity[] }>;
  needsCredit?(): Promise<boolean>;
  /** Live sidebar counts contributed by later layers. */
  counts?(): Promise<Partial<DiscoveryCounts>>;
}

export function coverageStatus(counts: TeamCounts): { ratio: number | null; status: CoverageStatus } {
  if (counts.invited === 0) return { ratio: null, status: "not_started" };
  const ratio = Math.min(1, counts.done / counts.invited);
  if (counts.done > 0 && counts.captures === 0) return { ratio, status: "needs_captures" };
  if (ratio >= 0.8) return { ratio, status: "on_track" };
  return { ratio, status: "in_progress" };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Team names are user text ("constructor", "__proto__"): read only a record's own keys. */
function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export class OverviewService {
  constructor(private readonly programmes: ProgrammeService, private readonly sources: OverviewSources = {}, private readonly now: () => Date = () => new Date()) {}

  async overview(programmeId: string): Promise<ProgrammeOverview> {
    const detail = await this.programmes.get(programmeId);
    const { programme, rabbits } = detail;
    const pid = programme.id;
    const [interviews, responses, captures, processes, sops, opportunities, needsCredit] = await Promise.all([
      this.sources.interviews?.(pid) ?? { done: 0, invited: 0, byTeam: {} as Record<string, { invited: number; done: number }> },
      this.sources.responses?.(pid) ?? { total: 0, open: 0 },
      this.sources.captures?.(pid) ?? { total: 0, hours: 0, byTeam: {} as Record<string, number> },
      this.sources.processes?.(pid) ?? { total: 0, endToEnd: 0 },
      this.sources.sops?.(pid) ?? { byTeam: {} as Record<string, number> },
      this.sources.opportunities?.(pid) ?? { total: 0, quickWins: 0, top: [] },
      this.sources.needsCredit?.() ?? false,
    ]);

    const stats: OverviewStat[] = [
      {
        key: "interviews",
        label: "Interviews",
        value: interviews.done,
        detail: interviews.invited > 0 ? `of ${interviews.invited} invited` : null,
        href: { view: "interviews", programmeId: pid, filter: { status: "done" } },
      },
      {
        key: "responses",
        label: "Responses",
        value: responses.total,
        detail: responses.total > 0 || responses.open > 0 ? `questionnaire, ${responses.open} open` : null,
        href: { view: "questionnaires", programmeId: pid },
      },
      {
        key: "captures",
        label: "Captures",
        value: captures.total,
        detail: captures.total > 0 ? `${Math.round(captures.hours)} h of real work` : null,
        href: { view: "captures", programmeId: pid },
      },
      {
        key: "processes",
        label: "Processes",
        value: processes.total,
        detail: processes.total > 0 ? `${processes.endToEnd} mapped end to end` : null,
        href: { view: "processes", programmeId: pid },
      },
      {
        key: "opportunities",
        label: "Opportunities",
        value: opportunities.total,
        detail: opportunities.total > 0 ? plural(opportunities.quickWins, "quick win", "quick wins") : null,
        href: { view: "opportunities", programmeId: pid },
      },
    ];

    const coverage: CoverageRow[] = programme.teams.map((team) => {
      const counts: TeamCounts = {
        invited: own(interviews.byTeam, team)?.invited ?? 0,
        done: own(interviews.byTeam, team)?.done ?? 0,
        captures: own(captures.byTeam, team) ?? 0,
        sops: own(sops.byTeam, team) ?? 0,
      };
      return { team, ...counts, ...coverageStatus(counts), href: { view: "interviews", programmeId: pid, filter: { team } } };
    });

    const needs: OverviewNeed[] = rabbits.filter((rabbit) => rabbit.hatch === "failed").map((rabbit) => ({ kind: "retry_hatch" as const, role: rabbit.role }));
    if (needsCredit) needs.push({ kind: "needs_credit" });

    return {
      programme,
      week: { current: programmeWeek(programme.startedAt, programme.weeks, this.now()), total: programme.weeks },
      stats,
      coverage,
      rabbits,
      topOpportunities: opportunities.top.slice(0, 4),
      needs,
      generatedAt: this.now().toISOString(),
    };
  }

  /** Live sidebar counts across the host's programmes (R41). Layers not shipped report 0. */
  async counts(): Promise<DiscoveryCounts> {
    const [programmes, extra] = await Promise.all([this.programmes.count(), this.sources.counts?.() ?? {}]);
    return { programmes, interviews: 0, questionnaires: 0, captures: 0, processes: 0, sops: 0, opportunities: 0, adoption: 0, ...extra };
  }
}
