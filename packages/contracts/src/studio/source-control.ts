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

/** Same rule as the gateway's project registry (`PROJECT_SLUG_REGEX`). */
const ProjectSlug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
/** A request names its project once: by folder path (the right panel) or by slug (studio-next). */
const ProjectRef = { project: ProjectPath.optional(), slug: ProjectSlug.optional() };
const oneProject = (value: { project?: string; slug?: string }) => (value.project === undefined) !== (value.slug === undefined);
const ONE_PROJECT = "Name the project by path or slug, not both";

export const StudioSourceControlProjectQuerySchema = z.strictObject(ProjectRef).refine(oneProject, ONE_PROJECT);
export const StudioSourceControlDiffQuerySchema = z.strictObject({ ...ProjectRef, path: RepoPath }).refine(oneProject, ONE_PROJECT);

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
  ...ProjectRef,
  message: z.string().trim().min(1).max(STUDIO_SOURCE_CONTROL_MESSAGE_MAX),
  paths: z.array(RepoPath).min(1).max(STUDIO_SOURCE_CONTROL_MAX_FILES).optional(),
}).refine(oneProject, ONE_PROJECT);
export const StudioSourceControlCommitResponseSchema = z.strictObject({ commitId: z.string().regex(/^[0-9a-f]{7,64}$/) });

/** 3h.1 "Ask claude to write the message": a draft for exactly the files a commit would take (all when unnamed). */
export const StudioSourceControlCommitMessageRequestSchema = z.strictObject({
  ...ProjectRef,
  paths: z.array(RepoPath).min(1).max(STUDIO_SOURCE_CONTROL_MAX_FILES).optional(),
}).refine(oneProject, ONE_PROJECT);
/** Why nothing can draft (WS-5's default-route lookup); the button's hint follows it. */
export const StudioSourceControlDraftNotReadySchema = z.enum(["no_default", "not_funded", "sign_in", "unsupported", "unavailable"]);
/** Who would draft the message: the owner's default route's label, or not ready and why (the button says it). */
export const StudioSourceControlDraftAgentResponseSchema = z.strictObject({
  ready: z.boolean(),
  label: z.string().min(1).max(32).nullable(),
  reason: StudioSourceControlDraftNotReadySchema.nullable(),
  /** The default route's harness id ("claude", "codex", "matrix"), when known. */
  harness: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).nullable(),
});
export type StudioSourceControlDraftNotReady = z.infer<typeof StudioSourceControlDraftNotReadySchema>;
export const StudioSourceControlCommitMessageResponseSchema = z.strictObject({
  /** Conventional Commits, at most 72 characters. */
  subject: z.string().min(1).max(72),
  body: z.string().max(STUDIO_SOURCE_CONTROL_MESSAGE_MAX),
});

export const StudioSourceControlRemoteRequestSchema = z.strictObject(ProjectRef).refine(oneProject, ONE_PROJECT);
export type StudioSourceControlProjectRef = { project?: string; slug?: string };

/** The branch's open pull request (Figma 3h.1 "Pull request" row). */
export const StudioSourceControlPullRequestSchema = z.strictObject({
  number: z.number().int().min(1).max(10_000_000),
  title: z.string().max(300),
  /** Only an https link on github.com is ever sent. */
  url: z.string().max(500).regex(/^https:\/\/github\.com\/[^\s]+$/).optional(),
  draft: z.boolean().optional(),
});
export const StudioSourceControlPullRequestResponseSchema = z.strictObject({
  pullRequest: StudioSourceControlPullRequestSchema.nullable(),
  /** True when a pull request can be opened here: a GitHub project with a remote, on a branch. */
  canOpen: z.boolean(),
});
export const StudioSourceControlCreatePullRequestResponseSchema = z.strictObject({ pullRequest: StudioSourceControlPullRequestSchema });

/**
 * The sidebar / Inbox Review shelf's `pr` fact (t14m): for an item's folder on its computer, the folder's current
 * branch and that branch's pull request, read with the computer's own git and gh. A merged PR auto-settles Done.
 */
export const STUDIO_PR_FACTS_MAX_FOLDERS = 64;
export const StudioPrFactSchema = z.strictObject({
  state: z.enum(["open", "merged", "closed"]),
  number: z.number().int().min(1).max(10_000_000),
  title: z.string().max(300),
  url: z.string().max(500).regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d{1,8}$/),
});
/**
 * A folder on the computer: home-relative as items carry it ("projects/matrix-os", "" = home) or an absolute
 * project folder. The computer resolves it inside its own home; ".." segments are refused.
 */
export function isStudioPrFactsFolder(value: string): boolean {
  return value.length <= 1024 && !value.includes("\0") && !value.includes("\n") && !value.split("/").includes("..");
}
const PrFactsFolder = z.string().max(1024).refine(isStudioPrFactsFolder, "Folder inside the home");
/** Items' folders (a terminal's live folder, a project's root); a subfolder of a repo is fine. */
export const StudioPrFactsRequestSchema = z.strictObject({
  folders: z.array(PrFactsFolder).min(1).max(STUDIO_PR_FACTS_MAX_FOLDERS),
});
const CheckoutRoot = PrFactsFolder.refine((value) => value.length > 0 && !value.startsWith("/"), "Home-relative checkout root");
export const StudioPrCheckoutSchema = z.strictObject({
  root: CheckoutRoot,
  /** The main checkout that owns the Git metadata. Equal to root for the main checkout. */
  repositoryRoot: CheckoutRoot,
  head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  githubRepository: z.string().max(201).regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable(),
});
/** One entry per requested folder. Local Git provenance is available independently of a GitHub answer. */
export const StudioPrFactsResponseSchema = z.strictObject({
  facts: z.array(z.strictObject({
    /** As the request named it. */
    folder: PrFactsFolder,
    branch: z.string().min(1).max(255).nullable(),
    pr: StudioPrFactSchema.nullable(),
    checkout: StudioPrCheckoutSchema.optional(),
  })).max(STUDIO_PR_FACTS_MAX_FOLDERS),
});
export type StudioPrFact = z.infer<typeof StudioPrFactSchema>;
export type StudioPrCheckout = z.infer<typeof StudioPrCheckoutSchema>;
export type StudioPrFactsResponse = z.infer<typeof StudioPrFactsResponseSchema>;

/** Error codes the client may show; anything else reads as "Source control is unavailable". */
export const StudioSourceControlErrorCodeSchema = z.enum([
  "not_a_project", "not_a_repository", "nothing_to_commit", "identity_missing", "no_remote",
  "push_rejected", "pull_conflict", "busy", "unavailable", "invalid_request",
  "github_unavailable", "pull_request_exists", "too_large", "not_ready",
]);

export type StudioSourceControlStatus = z.infer<typeof StudioSourceControlStatusSchema>;
export type StudioSourceControlFile = z.infer<typeof StudioSourceControlFileSchema>;
export type StudioSourceControlDiff = z.infer<typeof StudioSourceControlDiffSchema>;
export type StudioSourceControlPullRequest = z.infer<typeof StudioSourceControlPullRequestSchema>;
export type StudioSourceControlErrorCode = z.infer<typeof StudioSourceControlErrorCodeSchema>;
