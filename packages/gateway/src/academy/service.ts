import { sql, type Kysely } from "kysely";
import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import {
  SKILL_CATALOG_VERSION, type AcademyHome, type AcademyProfile, type AcademySettings, type HistorySource, type HistoryUpload, type HistoryUploadRequest,
  type TrackDetail, type TrackSummary,
} from "@matrix-os/contracts/academy";
import { ACADEMY_CATALOG, findTrack } from "@matrix-os/contracts/academy";
import type { AcademyDatabase } from "./database.js";
import { AcademyError } from "./errors.js";
import { MIN_PROFILE_SESSIONS, parseSnapshot, type InsightsSnapshot } from "./insights.js";
import { isAdventSeason, lessonStates, nextLesson, streakOf, trackSummary, type ProgressRow } from "./progress.js";

export interface AcademyProject { slug: string; name: string; branch: string }

/** Where exercises run: a throwaway worktree of a registered project, or a fresh sample folder. */
export interface AcademyWorkspace {
  listProjects(): Promise<AcademyProject[]>;
  create(input: { projectSlug: string | null; branch: string; runId: string }): Promise<{ worktreeId: string | null; path: string }>;
  remove(input: { projectSlug: string | null; worktreeId: string | null; path: string }): Promise<void>;
}

export interface AcademyServiceDeps {
  db: Kysely<AcademyDatabase>;
  ownerId: string;
  computerId: string;
  computerName: string;
  workspace: AcademyWorkspace;
  scanHistory: () => Promise<HistorySource[]>;
  now?: () => Date;
}

const MAX_SHOWN_PICKS = 6;
export const ADVENT_URL = "https://matrix.page/advent";

export function createAcademyCore(deps: AcademyServiceDeps) {
  const { db, ownerId } = deps;
  const now = deps.now ?? (() => new Date());

  async function progress(): Promise<ProgressRow[]> {
    const rows = await db.selectFrom("academy_progress").select(["lesson_id", "track_id", "done_at", "from_history", "points"])
      .where("owner_id", "=", ownerId).orderBy("done_at", "asc").limit(1_000).execute();
    return rows.map((row) => ({ lessonId: row.lesson_id, trackId: row.track_id, doneAt: new Date(row.done_at), fromHistory: row.from_history, points: row.points }));
  }

  async function snapshot(): Promise<{ data: InsightsSnapshot; computedAt: Date } | null> {
    const row = await db.selectFrom("academy_insights").select(["snapshot", "computed_at"]).where("owner_id", "=", ownerId).executeTakeFirst();
    const data = row ? parseSnapshot(row.snapshot) : null;
    return data && row ? { data, computedAt: new Date(row.computed_at) } : null;
  }

  async function settings(): Promise<AcademySettings> {
    const row = await db.selectFrom("academy_settings").select(["tutor_enabled", "contribute_to_team", "revision"]).where("owner_id", "=", ownerId).executeTakeFirst();
    return row ? { tutorEnabled: row.tutor_enabled, contributeToTeam: row.contribute_to_team, revision: row.revision } : { tutorEnabled: true, contributeToTeam: true, revision: 0 };
  }

  return {
    progress,
    snapshot,

    async home(): Promise<AcademyHome> {
      const [rows, insights, current, dismissed, projects] = await Promise.all([
        progress(), snapshot(), settings(),
        db.selectFrom("academy_dismissed_picks").select("pick_id").where("owner_id", "=", ownerId).limit(500).execute(),
        deps.workspace.listProjects(),
      ]);
      const at = now();
      const done = new Set(rows.map((row) => row.lessonId));
      const hasData = rows.length > 0 || (insights?.data.sessionCount ?? 0) >= MIN_PROFILE_SESSIONS;
      const hidden = new Set(dismissed.map((row) => row.pick_id));
      const next = nextLesson(rows) ?? (hasData ? { track: ACADEMY_CATALOG.find((track) => !track.starter)!, index: 0 } : null);
      const startedTracks = ACADEMY_CATALOG.filter((track) => track.lessons.some((lesson) => done.has(lesson.id)));
      const starters = ACADEMY_CATALOG.filter((track) => track.starter);
      const shown = hasData
        ? [...startedTracks, ...ACADEMY_CATALOG.filter((track) => !track.starter && !startedTracks.includes(track))].slice(0, 2)
        : [...starters, ...ACADEMY_CATALOG.filter((track) => !track.starter)].slice(0, 3);
      const weekAgo = at.getTime() - 7 * 86_400_000;
      const skills = insights?.data.skills ?? [];
      const count = (state: string) => skills.filter((skill) => skill.state === state).length;
      return {
        today: next ? {
          lessonId: next.track.lessons[next.index]!.id, trackId: next.track.id, title: next.track.lessons[next.index]!.title,
          minutes: next.track.lessons[next.index]!.mins, position: `Lesson ${next.index + 1}/${next.track.lessons.length}`,
          why: insights?.data.picks.find((pick) => pick.trackId === next.track.id)?.title ?? next.track.blurb, project: projects[0]?.name ?? null,
        } : null,
        stats: {
          lessonsDone: rows.length, lessonsThisWeek: rows.filter((row) => row.doneAt.getTime() >= weekAgo).length,
          findingsFixed: insights?.data.findings.fixed ?? 0, findingsTotal: insights?.data.findings.total ?? 0, hoursBackPerWeek: insights?.data.hoursBackPerWeek ?? null,
        },
        streak: streakOf(rows, at),
        picks: (insights?.data.picks ?? []).filter((pick) => !hidden.has(pick.id)).slice(0, MAX_SHOWN_PICKS),
        tracks: shown.map((track) => trackSummary(track, done, hasData ? null : "Fits your gaps")),
        trackTotal: ACADEMY_CATALOG.length,
        skillCounts: skills.length ? { strong: count("strong"), growing: count("growing"), never_tried: count("never_tried"), losing_time: count("losing_time") } : {},
        sessionCount: insights?.data.sessionCount ?? 0,
        tutor: current.tutorEnabled ? { name: "Your rabbit", computerName: deps.computerName, look: MATRIX_RABBIT_LOOK, tip: insights?.data.tutorTip ?? null } : null,
        hasData,
        placement: hasData ? null : { trackId: starters[0]!.id, lessonId: starters[0]!.lessons[0]!.id },
        advent: isAdventSeason(at) ? { text: "Matrix Advent: 1 lesson/day until Dec 24.", url: ADVENT_URL } : null,
        refreshFailed: false,
      };
    },

    async profile(): Promise<AcademyProfile> {
      const insights = await snapshot();
      const data = insights?.data;
      return {
        catalogVersion: SKILL_CATALOG_VERSION, computedAt: (insights?.computedAt ?? now()).toISOString(), windowDays: data?.windowDays ?? 90,
        computerName: deps.computerName, sessionCount: data?.sessionCount ?? 0, enoughData: (data?.sessionCount ?? 0) >= MIN_PROFILE_SESSIONS,
        persona: data?.persona ?? null, skills: data?.skills ?? [], sources: data?.sources ?? [], usage: data?.usage ?? null, style: data?.style ?? [],
        gapPlan: null,
      };
    },

    async dismissPick(id: string): Promise<void> {
      await db.insertInto("academy_dismissed_picks").values({ owner_id: ownerId, pick_id: id, dismissed_at: now() })
        .onConflict((oc) => oc.columns(["owner_id", "pick_id"]).doNothing()).execute();
    },

    async listTracks(): Promise<TrackSummary[]> {
      const done = new Set((await progress()).map((row) => row.lessonId));
      return ACADEMY_CATALOG.map((track) => trackSummary(track, done));
    },

    async getTrack(trackId: string): Promise<TrackDetail> {
      const track = findTrack(trackId);
      if (!track) throw new AcademyError("not_found");
      const [rows, projects, insights] = await Promise.all([progress(), deps.workspace.listProjects(), snapshot()]);
      const byLesson = new Map(rows.map((row) => [row.lessonId, row]));
      const own = rows.filter((row) => row.trackId === trackId);
      const pick = insights?.data.picks.find((entry) => entry.trackId === trackId);
      return {
        track: trackSummary(track, new Set(byLesson.keys())), lessons: lessonStates(track, byLesson),
        why: pick ? `Matched: ${pick.title}.` : track.blurb, lastActivityAt: own.at(-1)?.doneAt.toISOString() ?? null,
        streakDays: streakOf(rows, now()).current,
        projects: projects.slice(0, 50).map((project) => ({ id: project.slug, name: project.name, branch: project.branch, computerName: deps.computerName })),
        certificate: true,
      };
    },

    getSettings: settings,

    /** Optimistic concurrency in the write itself: the UPDATE only matches the revision the caller read. */
    async putSettings(input: { tutorEnabled: boolean; contributeToTeam: boolean; baseRevision: number }): Promise<AcademySettings> {
      return db.transaction().execute(async (trx) => {
        await trx.insertInto("academy_settings").values({ owner_id: ownerId, tutor_enabled: true, contribute_to_team: true, revision: 0, updated_at: now() })
          .onConflict((oc) => oc.column("owner_id").doNothing()).execute();
        const row = await trx.updateTable("academy_settings")
          .set({ tutor_enabled: input.tutorEnabled, contribute_to_team: input.contributeToTeam, revision: sql`revision + 1`, updated_at: now() })
          .where("owner_id", "=", ownerId).where("revision", "=", input.baseRevision)
          .returning(["tutor_enabled", "contribute_to_team", "revision"]).executeTakeFirst();
        if (!row) throw new AcademyError("conflict");
        return { tutorEnabled: row.tutor_enabled, contributeToTeam: row.contribute_to_team, revision: row.revision };
      });
    },

    historySources: deps.scanHistory,

    async historyStatus(): Promise<HistoryUpload> {
      const [row, insights] = await Promise.all([
        db.selectFrom("academy_history").select(["state", "pct", "eta_minutes", "updated_at"]).where("owner_id", "=", ownerId).executeTakeFirst(),
        snapshot(),
      ]);
      if (!row) return { state: insights ? "ready" : "idle", pct: insights ? 100 : 0, etaMinutes: null, computerName: deps.computerName };
      // The importer writes a newer snapshot when it finishes.
      if (insights && insights.computedAt.getTime() >= new Date(row.updated_at).getTime()) return { state: "ready", pct: 100, etaMinutes: null, computerName: deps.computerName };
      return { state: row.state as HistoryUpload["state"], pct: row.pct, etaMinutes: row.eta_minutes, computerName: deps.computerName };
    },

    /** Records the owner's consent (sources and goal); analysis runs on this computer and reports through the snapshot. */
    async historyUpload(input: HistoryUploadRequest): Promise<HistoryUpload> {
      const available = new Set((await deps.scanHistory()).map((source) => source.id));
      if (input.sources.some((source) => !available.has(source))) throw new AcademyError("invalid_request");
      const values = { state: "analyzing", pct: 0, eta_minutes: null, sources: JSON.stringify(input.sources), goal: input.goal, updated_at: now() };
      await db.insertInto("academy_history").values({ owner_id: ownerId, ...values })
        .onConflict((oc) => oc.column("owner_id").doUpdateSet(values)).execute();
      return { state: "analyzing", pct: 0, etaMinutes: null, computerName: deps.computerName };
    },
  };
}

export type AcademyCore = ReturnType<typeof createAcademyCore>;
