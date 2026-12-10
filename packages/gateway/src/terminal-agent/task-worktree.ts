import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { ProjectFenceError } from "../collaboration/project-fence.js";
import { createProjectManager } from "../project-manager.js";
import { createWorktreeManager } from "../worktree-manager.js";

const exec = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, timeout: 10_000 });
  return stdout.trimEnd();
}

async function repositoryRoot(cwd: string): Promise<string> {
  return realpath(await git(cwd, ["rev-parse", "--show-toplevel"]));
}

function commonDir(cwd: string): Promise<string> {
  return git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
}

/** Runs inside the terminal's project admission. A restarted task reopens its branch, including dirty files. */
export function createTaskWorktreeResolver(homePath: string) {
  const projects = createProjectManager({ homePath });
  const worktrees = createWorktreeManager({ homePath });
  return async (owner: string, projectId: string, requestId: string, cwd: string) => {
    // Unregistered terminal workspaces have no Matrix project policy.
    if (!projectId.startsWith("proj_")) return cwd;
    const ownerScope = { type: "user" as const, id: owner };
    const result = await projects.getProjectById(ownerScope, projectId);
    if (!result.ok) throw new ProjectFenceError(result.status === 404 ? "not_found" : "conflict");
    const project = result.project;
    if (project.worktreePerTask === undefined) return cwd;
    const root = await projects.resolveProjectWorkingDirectory(project);
    if (!root) throw new ProjectFenceError("conflict");
    if (!project.worktreePerTask) return resolve(cwd) === resolve(homePath) ? root : cwd;
    try {
      if (await repositoryRoot(root) !== root) throw new ProjectFenceError("conflict");
      const key = createHash("sha256").update(JSON.stringify([owner, project.id, requestId])).digest("hex").slice(0, 32);
      const branch = `matrix-task/${key}`;
      const checkout = await worktrees.createWorktree({
        ownerScope, projectSlug: project.slug, taskProjectId: project.id, branch, createBranch: true,
      });
      if (!checkout.ok) throw new ProjectFenceError("conflict");
      const path = checkout.worktree.path;
      const expected = join(await realpath(homePath), "worktrees", project.slug, checkout.worktree.id);
      // A cached record can outlive its checkout, repository or branch.
      if (await realpath(path) !== expected || await repositoryRoot(path) !== expected ||
        await commonDir(path) !== await commonDir(root) || await git(path, ["symbolic-ref", "--short", "HEAD"]) !== branch) {
        throw new ProjectFenceError("conflict");
      }
      return path;
    } catch (error: unknown) {
      if (error instanceof ProjectFenceError) throw error;
      console.warn("[terminal-agent] task checkout unavailable", error instanceof Error ? error.name : "UnknownError");
      throw new ProjectFenceError("conflict");
    }
  };
}
