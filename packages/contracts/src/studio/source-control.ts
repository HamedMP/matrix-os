import { z } from "zod/v4";

/**
 * Studio Source control over a project's git work tree (Figma 3h.1 `3052:14429`, 83.7 `3246:204282`):
 * `/api/studio/source-control/{status,diff,commit,push,pull}`. A project is named by its folder path as the
 * right panel knows it; the gateway accepts it only when it is a registered project's eligible working directory.
 */
export const STUDIO_SOURCE_CONTROL_MAX_FILES = 500;
export const STUDIO_SOURCE_CONTROL_MAX_DIFF_LINES = 5_000;
export const STUDIO_SOURCE_CONTROL_MAX_LINE = 2_000;
export const STUDIO_SOURCE_CONTROL_MESSAGE_MAX = 5_000;

const ProjectPath = z.string().min(1).max(1024).refine((value) => value.startsWith("/") && !value.includes("\0"), "Absolute project path");
const RepoPath = z.string().min(1).max(1024).refine((value) => !value.startsWith("/") && !value.includes("\0"), "Repository-relative path");
const Count = z.number().int().min(0).max(10_000_000);

export const StudioSourceControlProjectQuerySchema = z.strictObject({ project: ProjectPath });
export const StudioSourceControlDiffQuerySchema = z.strictObject({ project: ProjectPath, path: RepoPath });

export const StudioSourceControlFileSchema = z.strictObject({
  path: RepoPath,
  status: z.enum(["M", "A", "D", "R", "U"]),
  additions: Count,
  deletions: Count,
});

export const StudioSourceControlStatusSchema = z.strictObject({
  branch: z.string().min(1).max(255),
  base: z.string().min(1).max(255).nullable(),
  ahead: Count,
  behind: Count,
  files: z.array(StudioSourceControlFileSchema).max(STUDIO_SOURCE_CONTROL_MAX_FILES),
  /** True when the work tree had more changed files than the list carries. */
  truncated: z.boolean(),
  /** True when the project has a remote to push to (push and pull are offered only then). */
  hasRemote: z.boolean(),
});

export const StudioSourceControlDiffLineSchema = z.strictObject({
  kind: z.enum(["context", "add", "del"]),
  oldLine: z.number().int().min(1).nullable(),
  newLine: z.number().int().min(1).nullable(),
  text: z.string().max(STUDIO_SOURCE_CONTROL_MAX_LINE),
});

export const StudioSourceControlDiffSchema = z.strictObject({
  path: RepoPath,
  hunks: z.array(z.strictObject({ header: z.string().max(STUDIO_SOURCE_CONTROL_MAX_LINE), lines: z.array(StudioSourceControlDiffLineSchema) })).max(1_000),
  /** True when the diff was longer than the lines it carries, or binary. */
  truncated: z.boolean(),
});

export const StudioSourceControlCommitRequestSchema = z.strictObject({
  project: ProjectPath,
  message: z.string().trim().min(1).max(STUDIO_SOURCE_CONTROL_MESSAGE_MAX),
  paths: z.array(RepoPath).min(1).max(STUDIO_SOURCE_CONTROL_MAX_FILES).optional(),
});
export const StudioSourceControlCommitResponseSchema = z.strictObject({ commitId: z.string().regex(/^[0-9a-f]{7,64}$/) });

export const StudioSourceControlRemoteRequestSchema = z.strictObject({ project: ProjectPath });

/** Error codes the client may show; anything else reads as "Source control is unavailable". */
export const StudioSourceControlErrorCodeSchema = z.enum([
  "not_a_project", "not_a_repository", "nothing_to_commit", "identity_missing", "no_remote",
  "push_rejected", "pull_conflict", "busy", "unavailable", "invalid_request",
]);

export type StudioSourceControlStatus = z.infer<typeof StudioSourceControlStatusSchema>;
export type StudioSourceControlFile = z.infer<typeof StudioSourceControlFileSchema>;
export type StudioSourceControlDiff = z.infer<typeof StudioSourceControlDiffSchema>;
export type StudioSourceControlErrorCode = z.infer<typeof StudioSourceControlErrorCodeSchema>;
