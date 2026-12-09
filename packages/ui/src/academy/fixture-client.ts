import type { AcademyClient, AcademyOrgClient } from "@matrix-os/client";
import type {
  AcademyHome, AcademyProfile, AcademySettings, Certificate, CheckResult, ExerciseRun, Lesson, TeamOverview, TrackSummary,
} from "@matrix-os/contracts/academy";
import { fixtureCall, minutesAgo, type FixtureOptions } from "../studio-section/fixture.js";

const TRACKS: TrackSummary[] = [
  { id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "Plan mode, subagents, tests on your repo.", roles: ["Engineers"], lessonCount: 6, lessonsDone: 2, estimate: "~3 h", tag: "Engineers" },
  { id: "connect-tools", version: 1, title: "Connect tools (MCP)", blurb: "Connect issues, docs, and data safely.", roles: ["Engineers", "Ops"], lessonCount: 4, lessonsDone: 0, estimate: "~2 h", tag: "Fits your gaps" },
];

function lessons(trackId: string): Lesson[] {
  const titles = ["Plan before you build", "Split work with subagents", "Set agent boundaries", "Tests before done", "Recover from failures", "Keep context small"];
  return titles.slice(0, trackId === "agentic-coding" ? 6 : 4).map((title, index) => ({
    id: `${trackId}-l${index + 1}`, trackId, title, mins: 8, body: "", skills: [], doneFromHistory: index === 0,
    state: index < 2 ? "done" : "not_started",
  }));
}

/** In-memory Academy clients for the skeleton (flag `studio_v2_academy`). */
export function createAcademyFixtureClient(options: FixtureOptions = {}): AcademyClient {
  const now = options.now ?? (() => new Date());
  const empty = options.scenario === "empty";
  let settings: AcademySettings = { tutorEnabled: true, contributeToTeam: true, revision: 0 };
  let certificates: Certificate[] = empty ? [] : [{ id: "cert-1", trackId: "prompting-basics", trackTitle: "Prompting basics", trackVersion: 1, issuedAt: minutesAgo(now, 60 * 24 * 3), state: "private", verifyUrl: null }];
  const runs = new Map<string, ExerciseRun>();
  let checks = 0;

  const home = (): AcademyHome => ({
    today: empty ? null : { lessonId: "agentic-coding-l3", trackId: "agentic-coding", title: "Set agent boundaries", minutes: 8, position: "Lesson 3/6", why: "212 permission prompts last week" },
    stats: empty ? { lessonsDone: 0, lessonsThisWeek: 0, findingsFixed: 0, findingsTotal: 0, hoursBackPerWeek: null } : { lessonsDone: 9, lessonsThisWeek: 3, findingsFixed: 5, findingsTotal: 11, hoursBackPerWeek: 3 },
    streak: empty ? { current: 0, best: 0, freezes: 2, week: ["future", "future", "future", "future", "future", "future", "future"] } : { current: 12, best: 19, freezes: 1, week: ["done", "done", "done", "done", "done", "missed", "today"] },
    picks: empty ? [] : [
      { id: "pick-1", title: "Repeated pnpm test failures", detail: "23× this month · ~41 min", severity: "medium", lessonId: "agentic-coding-l5", minutes: 10 },
      { id: "pick-2", title: "Context limit restarts", detail: "14 sessions · 38 resets", severity: "medium", lessonId: "agentic-coding-l6", minutes: 10 },
    ],
    tracks: empty ? TRACKS.map((track) => ({ ...track, lessonsDone: 0, tag: null })) : TRACKS,
    skillCounts: empty ? {} : { strong: 4, growing: 3, never_tried: 3, losing_time: 2 },
    sessionCount: empty ? 0 : 1284,
    tutor: empty ? null : { name: "Pip", computerName: "Main computer", tip: "2 context resets yesterday. Try Lesson 3?" },
    hasData: !empty,
    refreshFailed: false,
  });

  const profile = (): AcademyProfile => ({
    catalogVersion: 1, computedAt: minutesAgo(now, 60), sessionCount: empty ? 0 : 1284, enoughData: !empty, persona: empty ? null : "Builder",
    skills: empty ? [] : [
      { id: "plan_mode", label: "Plan mode", level: 4, state: "strong", source: "history", evidence: "Plans first in 62% of sessions" },
      { id: "subagents", label: "Subagents", level: 2, state: "growing", source: "history", evidence: "Used in 9 sessions" },
      { id: "mcp_tools", label: "MCP and tools", level: 0, state: "never_tried", source: "history", evidence: null },
      { id: "failure_recovery", label: "Recovering from failures", level: 1, state: "losing_time", source: "history", evidence: "23× this month · ~41 min" },
    ],
    sources: empty ? [] : [{ source: "Claude Code", sessions: 1240 }, { source: "Codex", sessions: 44 }],
  });

  return {
    home: (call) => fixtureCall(options, home, call?.signal),
    profile: (call) => fixtureCall(options, profile, call?.signal),
    tracks: {
      list: (call) => fixtureCall(options, () => home().tracks, call?.signal),
      get: ({ trackId }, call) => fixtureCall(options, () => {
        const track = TRACKS.find((entry) => entry.id === trackId);
        if (!track) throw new Error("not_found");
        return { track, lessons: lessons(trackId), why: "Picked from 212 permission prompts last week" };
      }, call?.signal),
    },
    lessons: {
      start: ({ lessonId, computerId }, call) => fixtureCall(options, () => {
        const run: ExerciseRun = { id: `run-${runs.size + 1}`, lessonId, computerId, worktree: `~/projects/matrix-os/.worktrees/academy-${lessonId}`, branch: `academy/${lessonId}-1`, status: "running", lastCheck: null, expiresAt: minutesAgo(now, -120) };
        runs.set(run.id, run);
        return run;
      }, call?.signal),
    },
    runs: {
      check: ({ runId }, call) => fixtureCall(options, (): CheckResult => {
        if (!runs.has(runId)) throw new Error("not_found");
        checks += 1;
        return checks === 1 ? { status: "failed", failedCriteria: ["Permission profile not saved in the worktree"] } : { status: "passed", points: 20 };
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
        certificates = certificates.map((cert) => (cert.id === id ? { ...cert, state: "published", verifyUrl: `https://matrix-os.com/cert/${id}` } : cert));
        return certificates.find((cert) => cert.id === id)!;
      }, call?.signal),
      unpublish: ({ id }, call) => fixtureCall(options, () => {
        certificates = certificates.map((cert) => (cert.id === id ? { ...cert, state: "private", verifyUrl: null } : cert));
        return certificates.find((cert) => cert.id === id)!;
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
  return {
    overview: (_input, call) => fixtureCall(options, (): TeamOverview => (options.enabled === false ? { status: "not_enabled" } : {
      status: "enabled", period: "month",
      totals: { people: 42, activePct: 64, certificates: 11 },
      rows: [
        { groupId: "eng", name: "Engineering", people: 24, adoptionPct: 78, lessonsPerPerson: 3.4, topGap: "mcp_tools" },
        { groupId: "ops", name: "Operations", people: 15, adoptionPct: 52, lessonsPerPerson: 1.8, topGap: "plan_mode" },
        { groupId: "design", name: "Design", people: 3, adoptionPct: null, lessonsPerPerson: null, topGap: null },
      ],
    }), call?.signal),
    assignments: { create: (_input, call) => fixtureCall(options, () => ({ id: "assign-1" }), call?.signal) },
  };
}
