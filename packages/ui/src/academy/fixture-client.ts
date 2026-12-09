import type { AcademyClient, AcademyOrgClient, AcademyWorkshopClient } from "@matrix-os/client";
import type {
  AcademyHome, AcademySettings, AssignmentSummary, Certificate, CheckResult, ExerciseRun, HistoryUpload, TeamOverview, WorkshopConsole, WorkshopSeatBanner,
} from "@matrix-os/contracts/academy";
import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";
import {
  FIXTURE_HISTORY_SOURCES, FIXTURE_PROJECTS, FIXTURE_TEAM, FIXTURE_TRACKS, STARTER_TRACKS, fixtureAssignment, fixtureCertificate, fixtureLessons, fixturePlan,
  fixtureProfile, fixtureWorkshop,
} from "./fixture-data.js";

const MAX_FIXTURE_RUNS = 32;

/** In-memory Academy client (flag `studio_v2_academy`): Figma section 86 sample data for tests and review. */
export function createAcademyFixtureClient(options: FixtureOptions = {}): AcademyClient {
  const now = options.now ?? (() => new Date());
  const daysAgo = (days: number) => minutesAgo(now, days * 24 * 60);
  const empty = options.scenario === "empty";
  let settings: AcademySettings = { tutorEnabled: true, contributeToTeam: true, revision: 0 };
  let certificates: Certificate[] = empty ? [] : [fixtureCertificate(daysAgo(0))];
  let dismissed: string[] = [];
  let upload: HistoryUpload = { state: "idle", pct: 0, etaMinutes: null, computerName: "Main computer" };
  const runs = new Map<string, ExerciseRun>();
  let checks = 0;
  const tracks = empty ? STARTER_TRACKS : FIXTURE_TRACKS;

  const home = (): AcademyHome => ({
    today: empty ? null : { lessonId: "agentic-coding-l3", trackId: "agentic-coding", title: "Set agent boundaries", minutes: 8, position: "Lesson 3/6", why: "212 permission prompts last week", project: "matrix-os" },
    stats: empty ? { lessonsDone: 0, lessonsThisWeek: 0, findingsFixed: 0, findingsTotal: 0, hoursBackPerWeek: null } : { lessonsDone: 9, lessonsThisWeek: 3, findingsFixed: 5, findingsTotal: 11, hoursBackPerWeek: 3 },
    streak: empty ? { current: 0, best: 0, freezes: 2, week: ["future", "future", "future", "future", "future", "future", "future"] } : { current: 12, best: 19, freezes: 1, week: ["done", "done", "done", "done", "done", "missed", "today"] },
    picks: empty ? [] : [
      { id: "pick-1", title: "Repeated pnpm test failures", detail: "23× this month · ~41 min", severity: "medium" as const, trackId: "agentic-coding", lessonId: "agentic-coding-l5", minutes: 10 },
      { id: "pick-2", title: "Context limit restarts", detail: "14 sessions · 38 resets", severity: "medium" as const, trackId: "agentic-coding", lessonId: "agentic-coding-l6", minutes: 10 },
    ].filter((pick) => !dismissed.includes(pick.id)),
    tracks: empty ? STARTER_TRACKS : FIXTURE_TRACKS.slice(0, 2),
    trackTotal: 12,
    skillCounts: empty ? {} : { strong: 4, growing: 3, never_tried: 3, losing_time: 2 },
    sessionCount: empty ? 0 : 1284,
    tutor: empty ? null : { name: "Pip", computerName: "Main computer", look: MATRIX_RABBIT_LOOK, tip: "2 context resets yesterday. Try Lesson 3?" },
    hasData: !empty,
    placement: empty ? { trackId: "prompting-foundations", lessonId: "prompting-foundations-l1" } : null,
    advent: empty ? { text: "Matrix Advent: 1 lesson/day until Dec 24.", url: "https://matrix.page/advent" } : null,
    refreshFailed: false,
  });

  return {
    home: (call) => fixtureCall(options, home, call?.signal),
    profile: (call) => fixtureCall(options, () => {
      const profile = fixtureProfile(minutesAgo(now, 120));
      return empty ? { ...profile, sessionCount: 0, enoughData: false, persona: null, skills: [], sources: [], usage: null, style: [], gapPlan: null } : profile;
    }, call?.signal),
    picks: { dismiss: ({ id }, call) => fixtureCall(options, () => { dismissed = [...dismissed, id]; }, call?.signal) },
    tracks: {
      list: (call) => fixtureCall(options, () => [...tracks], call?.signal),
      get: ({ trackId }, call) => fixtureCall(options, () => {
        const track = [...FIXTURE_TRACKS, ...STARTER_TRACKS].find((entry) => entry.id === trackId);
        if (!track) throw new Error("not_found");
        const done = empty ? 0 : track.lessonsDone;
        return {
          track: { ...track, lessonsDone: done }, lessons: fixtureLessons(trackId, track.lessonCount, done, daysAgo),
          why: "Matched: 212 prompts · subagents gap · L1–2 skipped.", lastActivityAt: done > 0 ? daysAgo(2) : null, streakDays: empty ? 0 : 12,
          projects: FIXTURE_PROJECTS, certificate: true,
        };
      }, call?.signal),
    },
    lessons: {
      start: ({ lessonId, computerId, project }, call) => fixtureCall(options, () => {
        if (runs.size >= MAX_FIXTURE_RUNS) throw new Error("busy");
        const trackId = [...FIXTURE_TRACKS, ...STARTER_TRACKS].find((track) => lessonId.startsWith(`${track.id}-`))?.id ?? "agentic-coding";
        const name = project ? FIXTURE_PROJECTS.find((entry) => entry.id === project)?.name ?? null : "matrix-os";
        const run: ExerciseRun = {
          id: `run-${runs.size + 1}`, lessonId, trackId, computerId, project: name, worktree: `~/projects/${name ?? "academy-sample"}/.worktrees/${lessonId}`,
          branch: `academy/${lessonId}-${runs.size + 1}`, status: "running", lastCheck: null, expiresAt: minutesAgo(now, -7 * 24 * 60),
        };
        runs.set(run.id, run);
        return run;
      }, call?.signal),
    },
    runs: {
      check: ({ runId }, call) => fixtureCall(options, (): CheckResult => {
        if (!runs.has(runId)) throw new Error("not_found");
        checks += 1;
        return checks === 1
          ? { status: "failed", failedCriteria: ["git push blocked by profile"] }
          : { status: "passed", points: 20, criteria: ["Tests", "push blocked", "worktree only"], tutorNote: "~30 prompts/day saved. Keep in real checkout?" };
      }, call?.signal),
      keep: ({ runId }, call) => fixtureCall(options, () => {
        const run = runs.get(runId);
        if (!run) throw new Error("not_found");
        const next = { ...run, status: "kept" as const };
        runs.set(runId, next);
        return next;
      }, call?.signal),
      discard: ({ runId }, call) => fixtureCall(options, () => { runs.delete(runId); }, call?.signal),
    },
    certificates: {
      list: (call) => fixtureCall(options, () => certificates, call?.signal),
      publish: ({ id }, call) => fixtureCall(options, () => {
        certificates = certificates.map((cert) => (cert.id === id ? { ...cert, state: "published", verifyUrl: `https://app.matrix-os.com/cert/${id}` } : cert));
        return certificates.find((cert) => cert.id === id)!;
      }, call?.signal),
      unpublish: ({ id }, call) => fixtureCall(options, () => {
        certificates = certificates.map((cert) => (cert.id === id ? { ...cert, state: "private", verifyUrl: null } : cert));
        return certificates.find((cert) => cert.id === id)!;
      }, call?.signal),
    },
    history: {
      sources: (call) => fixtureCall(options, () => FIXTURE_HISTORY_SOURCES, call?.signal),
      status: (call) => fixtureCall(options, () => upload, call?.signal),
      upload: (_input, call) => fixtureCall(options, () => {
        upload = { state: "analyzing", pct: 62, etaMinutes: 3, computerName: "Main computer" };
        return upload;
      }, call?.signal),
    },
    settings: {
      get: (call) => fixtureCall(options, () => settings, call?.signal),
      put: ({ baseRevision, ...next }, call) => fixtureCall(options, () => {
        if (baseRevision !== settings.revision) throw new Error("conflict");
        settings = { ...next, revision: settings.revision + 1 };
        return settings;
      }, call?.signal),
    },
  };
}

export function createAcademyOrgFixtureClient(options: FixtureOptions & { enabled?: boolean } = {}): AcademyOrgClient {
  const now = options.now ?? (() => new Date());
  const daysAgo = (days: number) => minutesAgo(now, days * 24 * 60);
  let assignments: AssignmentSummary[] = [fixtureAssignment(daysAgo)];
  return {
    overview: ({ period }, call) => fixtureCall(options, (): TeamOverview => (
      options.enabled === false ? { status: "not_enabled", orgName: "Acme", memberCount: 214 } : { ...FIXTURE_TEAM, period }
    ), call?.signal),
    assignments: {
      list: (_input, call) => fixtureCall(options, () => (options.enabled === false ? [] : assignments), call?.signal),
      create: (input, call) => fixtureCall(options, () => {
        const people = input.targets.reduce((sum, target) => sum + (target.kind === "people" ? target.actorIds.length
          : target.kind === "role" ? FIXTURE_TEAM.roles.find((role) => role.role === target.role)?.people ?? 0
            : FIXTURE_TEAM.rows.find((row) => row.groupId === target.groupId)?.people ?? 0), 0);
        const id = `assign-${assignments.length + 1}`;
        assignments = [...assignments, { ...fixtureAssignment(daysAgo), id }];
        return { id, people };
      }, call?.signal),
      nudge: ({ assignmentId }, call) => fixtureCall(options, () => ({ nudged: assignments.find((entry) => entry.id === assignmentId)?.nudgeable ?? 0 }), call?.signal),
    },
    plans: { get: (_input, call) => fixtureCall(options, () => (options.enabled === false ? null : fixturePlan(daysAgo)), call?.signal) },
  };
}

export function createAcademyWorkshopFixtureClient(options: FixtureOptions & { seated?: boolean } = {}): AcademyWorkshopClient {
  const now = options.now ?? (() => new Date());
  const at = (minutes: number) => minutesAgo(now, minutes);
  let live: WorkshopConsole = fixtureWorkshop(at);
  let banner: WorkshopSeatBanner = {
    workshopId: live.id, title: "Acme Platform workshop", facilitator: "Nora K.", endsAt: at(-12), rank: 4, points: 140, nickname: "Sara", seat: 10, handRaised: false,
  };
  return {
    console: (_input, call) => fixtureCall(options, () => live, call?.signal),
    act: ({ action }, call) => fixtureCall(options, () => {
      if (action.type === "pause_all") live = { ...live, paused: true };
      else if (action.type === "resume_all") live = { ...live, paused: false };
      else if (action.type === "end") live = { ...live, ended: true };
      else if (action.type === "push_next") live = { ...live, exercise: { ...live.exercise, index: Math.min(live.exercise.index + 1, live.exercise.total) } };
      return live;
    }, call?.signal),
    seat: (call) => fixtureCall(options, () => (options.seated === false ? null : banner), call?.signal),
    raiseHand: ({ raised }, call) => fixtureCall(options, () => {
      banner = { ...banner, handRaised: raised };
      return banner;
    }, call?.signal),
  };
}
