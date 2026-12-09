import type {
  AcademyProfile, AssignmentSummary, Certificate, EducationPlan, HistorySource, Lesson, PracticeProject, TeamOverview, TrackSummary, WorkshopConsole,
} from "@matrix-os/contracts/academy";
import { MATRIX_RABBIT_LOOK, RABBIT_SEED_LOOKS } from "@matrix-os/contracts/rabbits";

/** Figma section 86 sample data: the fixture client serves it so every frame can be reviewed without a backend. */

export const FIXTURE_TRACKS: TrackSummary[] = [
  { id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "Plan mode, subagents, tests on your repo.", roles: ["Engineers"], lessonCount: 6, lessonsDone: 2, estimate: "~3 h", meta: "rabbit tutor", tag: "Engineers" },
  { id: "connect-tools", version: 1, title: "Connect tools (MCP)", blurb: "Connect issues, docs, and data safely.", roles: ["Engineers", "Ops"], lessonCount: 4, lessonsDone: 0, estimate: "~2 h", meta: null, tag: "Fits your gaps" },
  { id: "parallel-swarms", version: 1, title: "Parallel swarms", blurb: "Coordinate agents across computers.", roles: ["Engineers"], lessonCount: 5, lessonsDone: 0, estimate: "~3 h", meta: null, tag: "Fits your gaps" },
];

export const STARTER_TRACKS: TrackSummary[] = [
  { id: "prompting-foundations", version: 1, title: "Prompting foundations", blurb: "Briefs, context and checking answers.", roles: [], lessonCount: 4, lessonsDone: 0, estimate: "~1.5 h", meta: "no code needed", tag: "Fits your gaps" },
  { id: "first-agent", version: 1, title: "Your first agent", blurb: "Assign a job, set bounds, review output.", roles: [], lessonCount: 4, lessonsDone: 0, estimate: "~1 h", meta: "from the AI gym", tag: "Fits your gaps" },
  { id: "agentic-coding", version: 1, title: "Agentic coding", blurb: "Plan mode, subagents, tests on sample repo.", roles: ["Engineers"], lessonCount: 6, lessonsDone: 0, estimate: "~3 h", meta: "for engineers", tag: "Fits your gaps" },
];

const LESSON_ROWS: Array<Pick<Lesson, "title" | "mins" | "summary">> = [
  { title: "Write clear briefs", mins: 7, summary: "brief an agent in your repo" },
  { title: "Plan mode before code", mins: 9, summary: "plan, then build" },
  { title: "Set agent boundaries", mins: 8, summary: "exercise in your repo" },
  { title: "Split with subagents", mins: 12, summary: "2+ subagents, tests pass" },
  { title: "Tests first, then \"done\"", mins: 10, summary: "tests gate done" },
  { title: "Capstone: real fix", mins: 30, summary: "reviewed by your rabbit" },
];

export function fixtureLessons(trackId: string, lessonCount: number, done: number, at: (daysAgo: number) => string): Lesson[] {
  return LESSON_ROWS.slice(0, lessonCount).map((row, index) => ({
    id: `${trackId}-l${index + 1}`, trackId, ...row, body: index === 2 ? "Define which tools run, ask, or stay blocked." : "",
    keyIdea: index === 2 ? "Allow safe commands (tests). Deny irreversible ones (push)." : null,
    task: index === 2 ? "Allow pnpm test, block git push, verify block." : null,
    points: 20, hints: index === 2 ? ["Profiles live in .claude/settings.json.", "Deny rules beat allow rules."] : [],
    checks: index === 2 ? ["Tests run without prompt", "git push blocked by profile", "Saved in worktree only"] : ["Check passes in the worktree"],
    skills: [], doneFromHistory: false, doneAt: index < done ? at(4 - index * 2) : null,
    state: index < done ? "done" : index === done ? "in_progress" : index === done + 1 ? "not_started" : "locked",
  }));
}

export const FIXTURE_PROJECTS: PracticeProject[] = [
  { id: "~/projects/matrix-os", name: "matrix-os", branch: "main", computerName: "Main computer" },
  { id: "~/projects/site", name: "site", branch: "main", computerName: "Main computer" },
];

export function fixtureProfile(computedAt: string): AcademyProfile {
  return {
    catalogVersion: 1, computedAt, windowDays: 90, computerName: "Main computer", sessionCount: 1284, enoughData: true, persona: "Orchestrator",
    skills: [
      { id: "subagents", label: "Subagents & parallel", level: 0, state: "never_tried", source: "history", evidence: "0/214 long sessions" },
      { id: "mcp_tools", label: "MCP servers", level: 0, state: "never_tried", source: "history", evidence: "0 tools · 40× manual pastes" },
      { id: "failure_recovery", label: "Recovering from failures", level: 3, state: "losing_time", source: "history", evidence: "Same failure re-run 23×" },
      { id: "context", label: "Managing context", level: 3, state: "losing_time", source: "history", evidence: "14 sessions · 38 resets" },
      { id: "plan_mode", label: "Plan mode", level: 4, state: "strong", source: "history", evidence: "Plan first in 58% of sessions" },
      { id: "clear_briefs", label: "Clear briefs", level: 4, state: "strong", source: "history", evidence: "2.1 corrections/session (top 25%)" },
      { id: "tests_before_done", label: "Tests before done", level: 2, state: "growing", source: "history", evidence: "Tests before done in 31% of tasks" },
    ],
    sources: [
      { source: "Claude Code", sessions: 812, uploaded: true }, { source: "Codex", sessions: 301, uploaded: true },
      { source: "Matrix chats", sessions: 171, uploaded: true }, { source: "Cursor", sessions: 0, uploaded: false },
    ],
    usage: { tokens: 48_200_000, listPriceUsd: 212, cacheHitPct: 71, retryHours: 6.4, contextResets: 38, limitHits: 14 },
    style: ["Orchestrator", "Night owl", "Clear briefer"],
    gapPlan: { lessonIds: ["agentic-coding-l3", "agentic-coding-l4", "connect-tools-l1"], gapsCovered: 4, gapsTotal: 5, minutes: 35 },
  };
}

export const FIXTURE_HISTORY_SOURCES: HistorySource[] = [
  { id: "claude-code", label: "Claude Code", sessions: 812, since: "2026-08-01T00:00:00.000Z", bytes: 1_900_000_000, selected: true },
  { id: "codex", label: "Codex", sessions: 301, since: "2026-09-01T00:00:00.000Z", bytes: 620_000_000, selected: true },
  { id: "cursor", label: "Cursor", sessions: 41, since: null, bytes: 90_000_000, selected: false },
];

export function fixtureCertificate(issuedAt: string): Certificate {
  return {
    id: "cert-agentic-coding", trackId: "agentic-coding", trackTitle: "Agentic coding", trackVersion: 1, holderName: "Sara Lindqvist", lessonCount: 6,
    issuedAt, state: "private", verifyUrl: null,
    impact: [
      { label: "Subagents", before: "never tried", after: "18% of long sessions" },
      { label: "Same failure re-run", before: "23 / month", after: "4 / month" },
      { label: "Permission prompts", before: "212 / week", after: "31 / week" },
      { label: "Tests before \"done\"", before: "31% of tasks", after: "64% of tasks" },
    ],
  };
}

export const FIXTURE_TEAM: Extract<TeamOverview, { status: "enabled" }> = {
  status: "enabled", orgName: "Acme", memberCount: 214, period: "month",
  tiles: {
    adoption: { pct: 64, deltaPts: 11 }, weeklyActive: { active: 138, total: 214 },
    tracksInProgress: { total: 96, assigned: 41, selfPicked: 55 }, certificates: { total: 41, thisMonth: 12 },
  },
  roles: [
    { role: "engineers", label: "Engineers", people: 64, gap: { skill: "subagents", label: "Subagents & parallel", neverTriedPct: 61 }, track: { id: "agentic-coding", title: "Agentic coding" } },
    { role: "product-managers", label: "Product managers", people: 22, gap: { skill: "clear_briefs", label: "Agent specs & prototypes", neverTriedPct: 48 }, track: { id: "ai-for-pms", title: "AI at work for PMs" } },
    { role: "data-scientists", label: "Data scientists", people: 11, gap: { skill: "mcp_tools", label: "Agent notebooks", neverTriedPct: 55 }, track: { id: "agents-for-data", title: "Agents for data work" } },
    { role: "commercial", label: "Commercial", people: 49, gap: { skill: "context", label: "Cited research", neverTriedPct: 70 }, track: { id: "ai-for-sales", title: "AI for sales and success" } },
  ],
  rows: [
    { groupId: "platform", name: "Platform engineering", people: 18, roleLabel: "Engineers", adoptionPct: 78, activeWeekly: 14, topGap: { label: "Subagents", pct: 61 }, track: { id: "agentic-coding", title: "Agentic coding" } },
    { groupId: "product", name: "Product", people: 22, roleLabel: "PMs", adoptionPct: 59, activeWeekly: 13, topGap: { label: "Specs with agents", pct: 48 }, track: { id: "ai-for-pms", title: "AI at work for PMs" } },
    { groupId: "sales-emea", name: "Sales EMEA", people: 31, roleLabel: "Commercial", adoptionPct: 41, activeWeekly: 12, topGap: { label: "Cited research", pct: 70 }, track: { id: "ai-for-sales", title: "AI for sales and success" } },
    { groupId: "data", name: "Data", people: 11, roleLabel: "Data scientists", adoptionPct: 73, activeWeekly: 8, topGap: { label: "Notebooks", pct: 55 }, track: { id: "agents-for-data", title: "Agents for data work" } },
    { groupId: "legal", name: "Legal", people: 3, roleLabel: null, adoptionPct: null, activeWeekly: null, topGap: null, track: null },
  ],
};

export function fixtureAssignment(at: (daysAgo: number) => string): AssignmentSummary {
  return {
    id: "assign-1", track: { id: "agentic-coding", title: "Agentic coding" }, targetLabel: "Engineers, Data", dueAt: at(-10),
    counts: { finished: 21, inProgress: 31, notStarted: 23 },
    people: [
      { actorId: "u-jonas", name: "Jonas Weber", group: "Platform", status: "finished", finishedAt: at(3), lessonsDone: 6, lessonCount: 6, certificate: true },
      { actorId: "u-amira", name: "Amira Haddad", group: "Platform", status: "in_progress", finishedAt: null, lessonsDone: 4, lessonCount: 6, certificate: false },
      { actorId: "u-lea", name: "Lea Brandt", group: "Data", status: "finished", finishedAt: at(6), lessonsDone: 6, lessonCount: 6, certificate: true },
      { actorId: "u-tomas", name: "Tomás Ruiz", group: "Platform", status: "not_started", finishedAt: null, lessonsDone: 0, lessonCount: 6, certificate: false },
      { actorId: "u-mei", name: "Mei Chen", group: "Data", status: "in_progress", finishedAt: null, lessonsDone: 2, lessonCount: 6, certificate: false },
    ],
    morePeople: 70, nudgeable: 23,
    roi: {
      finishers: 21,
      metrics: [
        { id: "same-failure", label: "Same failure re-run", value: "−62%", detail: "median per person" },
        { id: "permission-prompts", label: "Permission prompts", value: "−71%", detail: "median per person" },
        { id: "time-back", label: "Est. time back", value: "≈ 2.4 h", detail: "per person per week" },
        { id: "ai-spend", label: "AI spend / person", value: "$38 → $34", detail: "list-price estimate" },
      ],
    },
  };
}

export function fixturePlan(at: (daysAgo: number) => string): EducationPlan {
  const rows: EducationPlan["rows"] = [
    { week: 1, title: "Kickoff: agent basics", meta: "Live workshop Dec 2 · 2 lessons", milestone: "Matrix ready", cohortPct: 100, status: "in_progress" },
    { week: 2, title: "From chat to agents", meta: "3 lessons · live session Tue 10:00", milestone: "first agent shipped", cohortPct: 64, status: "in_progress" },
    { week: 3, title: "Tools & context (MCP)", meta: "3 lessons · office hours Thu", milestone: "1 tool connected", cohortPct: null, status: "in_progress" },
    { week: 4, title: "Parallel work & swarms", meta: "2 lessons · live workshop", milestone: "2+ parallel agents", cohortPct: null, status: "in_progress" },
    { week: 5, title: "Automate a weekly job", meta: "2 lessons · pairs", milestone: "1 scheduled agent", cohortPct: null, status: "in_progress" },
    { week: 6, title: "Capstone & certificates", meta: "Demo day Jan 13", milestone: "capstone & cert", cohortPct: null, status: "in_progress" },
  ];
  return {
    id: "plan-acme", name: "Acme AI Academy", weeks: 6, people: 86, rows,
    reporting: { schedule: "Mon 09:00 · Eng & Product leads", contents: "Completion, milestones, 5+ impact, attendance", neverIncluded: "Profiles, histories, quiz answers" },
    onTrack: { pct: 71, people: 61, total: 86 }, milestones: { done: 2, total: 6, nextAt: at(-7) },
  };
}

const SEAT_ROWS: Array<Omit<WorkshopConsole["seats"][number], "flag"> & { flag: null | ["hand_up" | "idle", number] }> = [
  { seat: 1, nickname: "Ava", state: "working", flag: null, line: "Exercise 3 · agent planning", step: "plan mode · 4 steps", stepTone: "running" },
  { seat: 2, nickname: "Ben", state: "passed", flag: null, line: "Exercise 3 · passed in 6 min", step: "check passed · +20", stepTone: "ok" },
  { seat: 3, nickname: "Lea", state: "passed", flag: null, line: "Exercise 3 · passed in 7 min", step: "check passed · +20", stepTone: "ok" },
  { seat: 4, nickname: "Omar", state: "working", flag: null, line: "Exercise 3 · agent editing", step: "editing src/report.ts", stepTone: "running" },
  { seat: 5, nickname: "Amira", state: "stuck", flag: ["hand_up", 2], line: "Exercise 3 · check failing 3×", step: "pnpm test · 3 failing", stepTone: "error" },
  { seat: 6, nickname: "Kai", state: "working", flag: null, line: "Exercise 3 · running tests", step: "pnpm test · running", stepTone: "running" },
  { seat: 7, nickname: "Jonas", state: "working", flag: null, line: "Exercise 3 · agent editing", step: "editing src/report.ts", stepTone: "running" },
  { seat: 8, nickname: "Mei", state: "passed", flag: null, line: "Exercise 3 · passed in 9 min", step: "check passed · +20", stepTone: "ok" },
  { seat: 9, nickname: "Tomás", state: "stuck", flag: ["idle", 6], line: "Exercise 3 · no activity 6 min", step: "idle since 10:31", stepTone: "error" },
  { seat: 10, nickname: "Sara", state: "working", flag: null, line: "Exercise 3 · subagent spawned", step: "2 agents working", stepTone: "running" },
  { seat: 11, nickname: "Ines", state: "stuck", flag: ["hand_up", 2], line: "Exercise 3 · hand up", step: "permission denied: git", stepTone: "error" },
  { seat: 12, nickname: "Leo", state: "passed", flag: null, line: "Exercise 3 · passed in 8 min", step: "check passed · +20", stepTone: "ok" },
];

export function fixtureWorkshop(minutesAgoIso: (minutes: number) => string): WorkshopConsole {
  const board: Array<[string, number, number]> = [["Ben", 3, 90], ["quiet-otter", 3, 85], ["Lea", 3, 80], ["Mei", 3, 75], ["Leo", 3, 70], ["Sara", 2, 55]];
  return {
    id: "ws-acme-platform", title: "Agentic coding", orgName: "Acme Platform", seatsTotal: 24, facilitator: "Nora K.",
    startedAt: minutesAgoIso(42), paused: false, ended: false,
    exercise: { index: 3, total: 6, title: "Fix failing report test in worktree", endsAt: minutesAgoIso(-12), counts: { passed: 9, working: 12, stuck: 3 } },
    seats: SEAT_ROWS.map(({ flag, ...seat }) => ({ ...seat, flag: flag ? { kind: flag[0], since: minutesAgoIso(flag[1]) } : null })),
    moreSeats: 12,
    leaderboard: board.map(([nickname, done, points], index) => ({
      rank: index + 1, nickname, look: index === 1 ? MATRIX_RABBIT_LOOK : RABBIT_SEED_LOOKS[index % RABBIT_SEED_LOOKS.length]!, done, total: 3, points,
    })),
    scoring: "+20 check · +10 quiz · +5 streak.",
  };
}
