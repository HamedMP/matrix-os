import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  AcademyHomeSchema, AcademyProfileSchema, AssignmentCreateRequestSchema, CertificateSchema, CheckResultSchema, ExerciseRunSchema, HistoryUploadRequestSchema,
  LessonStartRequestSchema, PublicCertificateSchema, TeamOverviewSchema, TeamRowSchema, WorkshopActionSchema,
} from "@matrix-os/contracts/academy";

const at = "2026-12-09T10:00:00.000Z";

describe("academy contracts", () => {
  // Fault: Academy public-api domain or barrel imports absent .js siblings, breaking plain Node consumers.
  it("loads the public Academy domain, barrel, and sibling schemas in a plain Node process", async () => {
    const cwd = fileURLToPath(new URL("../../../packages/contracts/", import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", `
      import { BINDINGS, OPERATIONS, SCOPES } from "#public-api/domains/academy";
      import {
        AcademyHomeSchema, LessonStartRequestSchema, TeamOverviewSchema, WorkshopActionSchema,
      } from "@matrix-os/contracts/academy";
      const operations = Object.keys(OPERATIONS);
      const bindings = Object.keys(BINDINGS);
      const humanOnly = ["academy.certificates.publish", "academy.certificates.unpublish", "academy.org.assignments.create"];
      console.log(JSON.stringify({
        scopes: Object.keys(SCOPES).length,
        operations: operations.length,
        bindingsMatch: operations.length === bindings.length && operations.every((op) => op in BINDINGS),
        sameHome: OPERATIONS["academy.home"].output === AcademyHomeSchema,
        sameLessonStart: OPERATIONS["academy.lessons.start"].input === LessonStartRequestSchema,
        sameTeamOverview: OPERATIONS["academy.org.overview"].output === TeamOverviewSchema,
        workshopLoaded: typeof WorkshopActionSchema.safeParse === "function",
        humanOnly: humanOnly.every((op) => SCOPES[OPERATIONS[op].scope].humanOnly && BINDINGS[op].grantableTo.length === 0),
      }));
    `], { cwd, env: { PATH: process.env.PATH ?? "" }, timeout: 10_000 });
    expect(JSON.parse(stdout.trim())).toEqual({
      scopes: 5,
      operations: 21,
      bindingsMatch: true,
      sameHome: true,
      sameLessonStart: true,
      sameTeamOverview: true,
      workshopLoaded: true,
      humanOnly: true,
    });
  });

  it("parses a home with no data and requires a full week strip", () => {
    const home = {
      today: null, stats: { lessonsDone: 0, lessonsThisWeek: 0, findingsFixed: 0, findingsTotal: 0, hoursBackPerWeek: null },
      streak: { current: 0, best: 0, freezes: 2, week: ["future", "future", "future", "future", "future", "future", "future"] },
      picks: [], tracks: [], trackTotal: 0, skillCounts: {}, sessionCount: 0, tutor: null, hasData: false, placement: null, advent: null, refreshFailed: false,
    };
    expect(AcademyHomeSchema.parse(home).hasData).toBe(false);
    expect(AcademyHomeSchema.safeParse({ ...home, streak: { ...home.streak, week: ["done"] } }).success).toBe(false);
    expect(AcademyHomeSchema.safeParse({ ...home, streak: { ...home.streak, freezes: 3 } }).success).toBe(false);
  });

  it("keeps skill levels within 0-5 and skill ids within the catalog", () => {
    const skill = { id: "plan_mode", label: "Plan mode", level: 5, state: "strong", source: "history", evidence: null };
    const profile = {
      catalogVersion: 1, computedAt: at, windowDays: 90, computerName: "Main computer", sessionCount: 12, enoughData: true, persona: null, skills: [skill],
      sources: [], usage: null, style: [], gapPlan: null,
    };
    expect(AcademyProfileSchema.safeParse(profile).success).toBe(true);
    expect(AcademyProfileSchema.safeParse({ ...profile, skills: [{ ...skill, level: 6 }] }).success).toBe(false);
    expect(AcademyProfileSchema.safeParse({ ...profile, skills: [{ ...skill, id: "prompting" }] }).success).toBe(false);
  });

  // Fault: "Check couldn't run" treated as a failed check that costs the learner a streak.
  it("keeps couldn't-run distinct from failed, and failed always names a criterion", () => {
    expect(CheckResultSchema.parse({ status: "couldnt_run" }).status).toBe("couldnt_run");
    expect(CheckResultSchema.safeParse({ status: "failed", failedCriteria: [] }).success).toBe(false);
    expect(CheckResultSchema.safeParse({ status: "passed", points: 20, criteria: ["Tests"], tutorNote: null }).success).toBe(true);
  });

  it("validates lesson slugs and exercise branch names", () => {
    expect(LessonStartRequestSchema.safeParse({ lessonId: "set-boundaries", computerId: "computer:primary", project: null }).success).toBe(true);
    expect(LessonStartRequestSchema.safeParse({ lessonId: "../x", computerId: "c", project: null }).success).toBe(false);
    const runBody = {
      id: "r1", lessonId: "l1", trackId: "t1", computerId: "c", project: null, worktree: "/w", branch: "academy/agentic-coding-l1-1", status: "running", lastCheck: null, expiresAt: at,
    };
    expect(ExerciseRunSchema.safeParse(runBody).success).toBe(true);
    expect(ExerciseRunSchema.safeParse({ ...runBody, branch: "main" }).success).toBe(false);
    expect(ExerciseRunSchema.safeParse({ ...runBody, branch: "academy/../main-1" }).success).toBe(false);
  });

  // Fault: the public verify page leaks the private 30-day impact.
  it("keeps the public certificate to name, track and date", () => {
    const cert = {
      id: "c1", trackId: "t", trackTitle: "T", trackVersion: 1, holderName: "Sara", lessonCount: 6, issuedAt: at, state: "published",
      verifyUrl: "https://app.matrix-os.com/cert/abc", impact: [{ label: "Subagents", before: "never", after: "18%" }],
    };
    expect(CertificateSchema.safeParse(cert).success).toBe(true);
    expect(PublicCertificateSchema.safeParse({ holderName: "Sara", trackTitle: "T", trackVersion: 1, lessonCount: 6, issuedAt: at }).success).toBe(true);
    expect(PublicCertificateSchema.safeParse({ holderName: "Sara", trackTitle: "T", trackVersion: 1, lessonCount: 6, issuedAt: at, impact: cert.impact }).success).toBe(false);
  });

  it("caps assignment notes at 500 and needs at least one target", () => {
    const assign = { trackId: "agentic-coding", targets: [{ kind: "role", role: "engineers" }], dueAt: null, note: "x".repeat(500) };
    expect(AssignmentCreateRequestSchema.safeParse(assign).success).toBe(true);
    expect(AssignmentCreateRequestSchema.safeParse({ ...assign, note: "x".repeat(501) }).success).toBe(false);
    expect(AssignmentCreateRequestSchema.safeParse({ ...assign, targets: [] }).success).toBe(false);
  });

  // Fault: a small team's numbers rendered as 0 instead of hidden, which identifies people.
  it("rejects numbers on groups under 5 and represents hidden cells as null", () => {
    const row = { groupId: "g", name: "Legal", people: 3, roleLabel: null, adoptionPct: null, activeWeekly: null, topGap: null, track: null };
    expect(TeamRowSchema.safeParse(row).success).toBe(true);
    expect(TeamRowSchema.safeParse({ ...row, adoptionPct: 0 }).success).toBe(false);
    expect(TeamRowSchema.safeParse({ ...row, activeWeekly: 1 }).success).toBe(false);
    expect(TeamOverviewSchema.parse({ status: "not_enabled", orgName: "Acme", memberCount: 3 }).status).toBe("not_enabled");
  });

  it("bounds history uploads and workshop hints", () => {
    expect(HistoryUploadRequestSchema.safeParse({ sources: ["claude-code"], goal: "engineer" }).success).toBe(true);
    expect(HistoryUploadRequestSchema.safeParse({ sources: [], goal: "engineer" }).success).toBe(false);
    expect(HistoryUploadRequestSchema.safeParse({ sources: ["../etc"], goal: "engineer" }).success).toBe(false);
    expect(WorkshopActionSchema.safeParse({ type: "send_hint", text: "x".repeat(281) }).success).toBe(false);
  });
});
