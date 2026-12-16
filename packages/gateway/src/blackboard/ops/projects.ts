/**
 * `projects.list`, `worktrees.list`, `worktrees.diff` and `prs.get` (spec 2797
 * → Operations to add), backed by `projects.ts`, `worktree-manager.ts`,
 * `git-log.ts` and the project manager's pull request list. Rows keep names,
 * branches and counts: never an absolute folder. A project of another owner
 * answers like a missing one.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import { createGitLog } from "../../git-log.js";
import { createProjectManager } from "../../project-manager.js";
import { listProjects } from "../../projects.js";
import { ownerScopeFromPrincipal } from "../../request-principal.js";
import { createWorktreeManager } from "../../worktree-manager.js";
import { OpError, type CallHandler, type OpContext } from "./types.js";

type Failed = { ok: false; status: number };
type ProjectManager = ReturnType<typeof createProjectManager>;

export interface ProjectsPort {
  listProjects(): ReturnType<typeof listProjects>;
  listWorktrees: ReturnType<typeof createWorktreeManager>["listWorktrees"];
  getProject: ProjectManager["getProject"];
  getCommitDiff: ReturnType<typeof createGitLog>["getCommitDiff"];
  listPullRequests: ProjectManager["listPullRequests"];
}

export function projectsFromHome(homePath: string): ProjectsPort {
  const projects = createProjectManager({ homePath });
  const worktrees = createWorktreeManager({ homePath });
  const gitLog = createGitLog({ homePath });
  return {
    listProjects: () => listProjects(homePath, "projects"),
    listWorktrees: (slug, owner) => worktrees.listWorktrees(slug, owner),
    getProject: (slug, owner) => projects.getProject(slug, owner),
    getCommitDiff: (slug, sha, options) => gitLog.getCommitDiff(slug, sha, options),
    listPullRequests: (slug, owner) => projects.listPullRequests(slug, owner),
  };
}

const MAX_DIFF_FILES = 200;
const MAX_DIFF_LINES = 4_000;
const MAX_PATCH = 16_000;

function fail(result: Failed): never {
  if (result.status === 404) throw new OpError("not_found");
  if (result.status === 400) throw new OpError("invalid_request");
  if (result.status === 409) throw new OpError("conflict");
  throw new OpError("unavailable");
}

const owner = (ctx: OpContext) => ownerScopeFromPrincipal(ctx.principal);

export function projectsOperations(port: ProjectsPort | undefined): Record<string, CallHandler> {
  const projects = (): ProjectsPort => {
    if (!port) throw new OpError("unavailable");
    return port;
  };
  return {
    "projects.list": {
      kind: "call",
      run: async () => {
        const listed = await projects().listProjects();
        if (!listed.ok) fail(listed);
        return listed.projects.slice(0, 500).map((project) => ({
          name: project.name.slice(0, 200),
          path: project.path.slice(0, 1_024),
          isGit: project.isGit,
          branch: (project.branch ?? "").slice(0, 200),
          dirtyCount: project.dirtyCount,
          modified: project.modified ?? "",
        }));
      },
    },
    "worktrees.list": {
      kind: "call",
      run: async (input: AppOsInput<"worktrees.list">, ctx) => {
        const listed = await projects().listWorktrees(input.projectSlug, owner(ctx));
        if (!listed.ok) fail(listed);
        return listed.worktrees.slice(0, 500).map((worktree) => ({
          id: worktree.id,
          project: worktree.projectSlug,
          branch: worktree.currentBranch,
          sourceBranch: worktree.sourceBranch,
          dirty: worktree.dirtyState,
          dirtyCount: worktree.dirtyCount ?? 0,
          prNumber: worktree.pr?.number ?? 0,
          createdAt: worktree.createdAt,
        }));
      },
    },
    "worktrees.diff": {
      kind: "call",
      run: async (input: AppOsInput<"worktrees.diff">, ctx) => {
        // git-log resolves any project by slug; ownership is checked here first.
        const project = await projects().getProject(input.projectSlug, owner(ctx));
        if (!project.ok) fail(project);
        const diff = await projects().getCommitDiff(input.projectSlug, input.sha, { maxFiles: MAX_DIFF_FILES, maxLines: MAX_DIFF_LINES });
        if (!diff.ok) fail(diff);
        return diff.files.map((file) => ({
          path: file.path,
          oldPath: file.oldPath ?? "",
          status: file.status.slice(0, 20),
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
          binary: file.binary,
          patch: (file.patch ?? "").slice(0, MAX_PATCH),
          truncated: file.truncated || (file.patch?.length ?? 0) > MAX_PATCH,
        }));
      },
    },
    "prs.get": {
      kind: "call",
      // TODO(2797): checks and diff stats need a GitHub reader the project manager does not have yet.
      run: async (input: AppOsInput<"prs.get">, ctx) => {
        const listed = await projects().listPullRequests(input.projectSlug, owner(ctx));
        if (!listed.ok) fail(listed);
        const pr = listed.prs.find((candidate) => candidate.number === input.number);
        if (!pr) throw new OpError("not_found");
        return { ...pr, author: pr.author ?? "" };
      },
    },
  };
}
