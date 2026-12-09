import { describe, expect, it } from "vitest";
import {
  AcademyHomeSchema, AcademyProfileSchema, AssignmentCreateRequestSchema, CertificateSchema, CheckResultSchema, ExerciseRunSchema, LessonStartRequestSchema,
  TeamOverviewSchema,
} from "@matrix-os/contracts/academy";

const at = "2026-12-09T10:00:00.000Z";

describe("academy contracts", () => {
  it("parses a home with no data and requires a full week strip", () => {
    const home = {
      today: null, stats: { lessonsDone: 0, lessonsThisWeek: 0, findingsFixed: 0, findingsTotal: 0, hoursBackPerWeek: null },
      streak: { current: 0, best: 0, freezes: 2, week: ["future", "future", "future", "future", "future", "future", "future"] },
      picks: [], tracks: [], skillCounts: {}, sessionCount: 0, tutor: null, hasData: false, refreshFailed: false,
    };
    expect(AcademyHomeSchema.parse(home).hasData).toBe(false);
    expect(AcademyHomeSchema.safeParse({ ...home, streak: { ...home.streak, week: ["done"] } }).success).toBe(false);
    expect(AcademyHomeSchema.safeParse({ ...home, streak: { ...home.streak, freezes: 3 } }).success).toBe(false);
  });

  it("keeps skill levels within 0-5 and skill ids within the catalog", () => {
    const skill = { id: "plan_mode", label: "Plan mode", level: 5, state: "strong", source: "history", evidence: null };
    const profile = { catalogVersion: 1, computedAt: at, sessionCount: 12, enoughData: true, persona: null, skills: [skill], sources: [] };
    expect(AcademyProfileSchema.safeParse(profile).success).toBe(true);
    expect(AcademyProfileSchema.safeParse({ ...profile, skills: [{ ...skill, level: 6 }] }).success).toBe(false);
    expect(AcademyProfileSchema.safeParse({ ...profile, skills: [{ ...skill, id: "prompting" }] }).success).toBe(false);
  });

  // Fault: "Check couldn't run" treated as a failed check that costs the learner a streak.
  it("keeps couldn't-run distinct from failed, and failed always names a criterion", () => {
    expect(CheckResultSchema.parse({ status: "couldnt_run" }).status).toBe("couldnt_run");
    expect(CheckResultSchema.safeParse({ status: "failed", failedCriteria: [] }).success).toBe(false);
    expect(CheckResultSchema.safeParse({ status: "passed", points: 20 }).success).toBe(true);
  });

  it("validates lesson slugs and exercise branch names", () => {
    expect(LessonStartRequestSchema.safeParse({ lessonId: "set-boundaries", computerId: "computer:primary", project: null }).success).toBe(true);
    expect(LessonStartRequestSchema.safeParse({ lessonId: "../x", computerId: "c", project: null }).success).toBe(false);
    const runBody = { id: "r1", lessonId: "l1", computerId: "c", worktree: "/w", branch: "academy/agentic-coding-l1-1", status: "running", lastCheck: null, expiresAt: at };
    expect(ExerciseRunSchema.safeParse(runBody).success).toBe(true);
    expect(ExerciseRunSchema.safeParse({ ...runBody, branch: "main" }).success).toBe(false);
  });

  it("publishes certificates only with a verify link and caps assignment notes at 500", () => {
    expect(CertificateSchema.safeParse({ id: "c1", trackId: "t", trackTitle: "T", trackVersion: 1, issuedAt: at, state: "published", verifyUrl: "https://matrix-os.com/cert/abc" }).success).toBe(true);
    const assign = { trackId: "agentic-coding", target: { kind: "role", role: "Engineers" }, dueAt: null, note: "x".repeat(500) };
    expect(AssignmentCreateRequestSchema.safeParse(assign).success).toBe(true);
    expect(AssignmentCreateRequestSchema.safeParse({ ...assign, note: "x".repeat(501) }).success).toBe(false);
  });

  // Fault: a small team's numbers rendered as 0 instead of hidden, which identifies people.
  it("represents hidden team cells as null, never zero", () => {
    const overview = { status: "enabled", period: "month", totals: { people: 40, activePct: 62, certificates: null }, rows: [{ groupId: "g", name: "Design", people: 3, adoptionPct: null, lessonsPerPerson: null, topGap: null }] };
    expect(TeamOverviewSchema.parse(overview)).toMatchObject({ rows: [{ adoptionPct: null }] });
    expect(TeamOverviewSchema.parse({ status: "not_enabled" }).status).toBe("not_enabled");
  });
});
