import { z } from "zod/v4";

/**
 * Tests & CI right-panel tab (Figma 83.8): the active project's local test run and
 * the CI checks of its branch's pull request. Lists are capped; unknown values are null.
 */
export const PROJECT_TEST_MAX_FAILURES = 50;
export const PROJECT_TEST_MAX_FILES = 50;
export const PROJECT_CI_MAX_CHECKS = 100;

export const ProjectPathSchema = z.string().min(1).max(1024).refine((value) => !value.includes("\0"));
export const TestFrameworkSchema = z.enum(["vitest", "jest", "bun", "pytest"]);

export const ProjectTestFailureSchema = z.object({
  file: z.string().max(1024).nullable(),
  name: z.string().min(1).max(512),
  message: z.string().max(512).nullable(),
  line: z.number().int().min(1).nullable(),
}).strict();
export type ProjectTestFailure = z.infer<typeof ProjectTestFailureSchema>;

export const ProjectTestFileSchema = z.object({
  file: z.string().min(1).max(1024),
  tests: z.number().int().min(0),
  durationMs: z.number().min(0).nullable(),
}).strict();
export type ProjectTestFile = z.infer<typeof ProjectTestFileSchema>;

export const ProjectTestRunStateSchema = z.enum(["running", "done", "failed_to_start", "timed_out", "cancelled"]);
export const ProjectTestRunSchema = z.object({
  id: z.string().uuid(),
  state: ProjectTestRunStateSchema,
  failedOnly: z.boolean(),
  command: z.array(z.string().max(512)).max(64),
  framework: TestFrameworkSchema.nullable(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  exitCode: z.number().int().nullable(),
  /** Null when no parser understood the output: the tab then shows the exit code only, never "0 failed". */
  passed: z.number().int().min(0).nullable(),
  failed: z.number().int().min(0).nullable(),
  failures: z.array(ProjectTestFailureSchema).max(PROJECT_TEST_MAX_FAILURES),
  /** Failures beyond the cap ("and N more"). */
  moreFailures: z.number().int().min(0),
  passedFiles: z.array(ProjectTestFileSchema).max(PROJECT_TEST_MAX_FILES),
}).strict();
export type ProjectTestRun = z.infer<typeof ProjectTestRunSchema>;
export const RunProjectTestsResponseSchema = z.object({ run: ProjectTestRunSchema }).strict();

export const ProjectTestsStateSchema = z.object({
  /** The detected command, or null when the project has none we can run (the tab says so). */
  command: z.array(z.string().max(512)).max(64).nullable(),
  latest: ProjectTestRunSchema.nullable(),
}).strict();
export type ProjectTestsState = z.infer<typeof ProjectTestsStateSchema>;

export const RunProjectTestsRequestSchema = z.object({
  projectPath: ProjectPathSchema,
  failedOnly: z.boolean().default(false),
}).strict();
export type RunProjectTestsRequest = z.input<typeof RunProjectTestsRequestSchema>;

export const CiCheckStateSchema = z.enum(["passed", "failed", "running", "pending", "skipped", "cancelled"]);
export const CiCheckSchema = z.object({
  name: z.string().min(1).max(200),
  state: CiCheckStateSchema,
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
  url: z.string().url().max(2048).nullable(),
}).strict();
export type CiCheck = z.infer<typeof CiCheckSchema>;

export const ProjectCiSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ok"),
    pr: z.object({ number: z.number().int().min(1), url: z.string().url().max(2048) }).strict(),
    checks: z.array(CiCheckSchema).max(PROJECT_CI_MAX_CHECKS),
  }).strict(),
  z.object({
    state: z.literal("unavailable"),
    reason: z.enum(["no_pr", "gh_missing", "gh_unauthenticated", "error"]),
  }).strict(),
]);
export type ProjectCi = z.infer<typeof ProjectCiSchema>;

/** "Rerun failed" (3h.3): at most this many GitHub Actions runs are rerun per request. */
export const PROJECT_CI_MAX_RERUNS = 10;
export const RerunFailedCiRequestSchema = z.object({ projectPath: ProjectPathSchema }).strict();
export type RerunFailedCiRequest = z.infer<typeof RerunFailedCiRequestSchema>;
export const RerunFailedCiResponseSchema = z.discriminatedUnion("state", [
  /** How many failed Actions runs were asked to rerun their failed jobs. */
  z.object({ state: z.literal("ok"), runs: z.number().int().min(1).max(PROJECT_CI_MAX_RERUNS) }).strict(),
  z.object({
    state: z.literal("unavailable"),
    reason: z.enum(["no_pr", "no_failed", "gh_missing", "gh_unauthenticated", "error"]),
  }).strict(),
]);
export type RerunFailedCiResponse = z.infer<typeof RerunFailedCiResponseSchema>;
