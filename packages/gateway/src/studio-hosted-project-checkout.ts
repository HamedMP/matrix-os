import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  StudioCheckoutGitSchema, StudioHostedProjectCheckoutResponseSchema, type StudioCheckoutGit, type StudioProjectId,
} from "@matrix-os/contracts/studio";
import { readHostedCheckoutProof } from "@matrix-os/terminal-runtime";
import { isFsError } from "./app-gallery/pinned-directory.js";
import { canonicalProjectFolder } from "./project-folder-path.js";
import type { createProjectManager, ProjectConfig } from "./project-manager.js";
import type { OwnerScope } from "./state-ops.js";
import { parsePorcelainV2 } from "./studio-source-control/git-repo.js";
import { runBounded } from "./studio-source-control/run-bounded.js";

const MAX_ACTIVE_READS = 8;
const unknownGit: StudioCheckoutGit = { branch: null, ahead: null, behind: null, status: "unavailable" };
type Folder = NonNullable<Awaited<ReturnType<typeof canonicalProjectFolder>>>;

async function observeCheckout(folder: Folder) {
  const directory = await lstat(folder.directory, { bigint: true });
  if (!directory.isDirectory()) return null;
  const identity = `${directory.dev}:${directory.ino}:${directory.birthtimeNs}`;
  try { await lstat(join(folder.directory, ".git")); }
  catch (error) {
    if (isFsError(error, "ENOENT")) return { identity, ownGit: false };
    throw error;
  }
  const proof = await readHostedCheckoutProof(folder.home, folder.directory, folder.path);
  if (proof?.checkout !== folder.directory) return null;
  return { identity: JSON.stringify([identity, proof.identity]), ownGit: true };
}

async function readGit(folder: Folder, ownGit: boolean, signal: AbortSignal): Promise<StudioCheckoutGit> {
  if (!ownGit) return { ...unknownGit, status: "not_git" };
  try {
    const result = await runBounded("/usr/bin/git", [
      "--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "-z", "--ignore-submodules=all",
    ], folder.directory, {
      PATH: "/usr/bin:/bin", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_CEILING_DIRECTORIES: dirname(folder.home),
    }, { timeoutMs: 1_500, maxBytes: 128 * 1024, signal });
    if (result.code !== 0 || result.truncated) return unknownGit;
    const status = parsePorcelainV2(result.stdout);
    const parsed = StudioCheckoutGitSchema.safeParse({
      branch: result.stdout.split("\0").includes("# branch.head (detached)") ? null : status.branch,
      ahead: status.upstream ? status.ahead : null, behind: status.upstream ? status.behind : null,
      status: status.entries.length ? "dirty" : "clean",
    });
    return parsed.success ? parsed.data : unknownGit;
  } catch (error) {
    signal.throwIfAborted();
    console.warn("[studio-project-checkout] Git read unavailable", error instanceof Error ? error.name : "UnknownError");
    return unknownGit;
  }
}

const missing = { ok: false, status: 404, error: { code: "not_found", message: "Project checkout was not found" } } as const;
const changed = { ok: false, status: 409, error: { code: "target_changed", message: "Project checkout changed. Reopen it and try again" } } as const;
const unavailable = { ok: false, status: 503, error: { code: "unavailable", message: "Project checkout is unavailable" } } as const;

export function createHostedStudioProjectCheckoutReader(options: {
  homePath: string;
  manager: Pick<ReturnType<typeof createProjectManager>, "getProjectById" | "getProject" | "resolveProjectWorkingDirectory">;
}) {
  let activeReads = 0;
  const { homePath, manager } = options;
  async function folderFor(project: ProjectConfig) {
    const directory = await manager.resolveProjectWorkingDirectory(project);
    return directory ? canonicalProjectFolder(homePath, directory) : null;
  }
  return async (projectId: StudioProjectId, computerId: string, ownerScope: OwnerScope, signal: AbortSignal) => {
    if (activeReads >= MAX_ACTIVE_READS) return unavailable;
    activeReads += 1;
    try {
      signal.throwIfAborted();
      const current = await manager.getProjectById(ownerScope, projectId);
      if (!current.ok) return current;
      const folder = await folderFor(current.project);
      if (!folder) return missing;
      const observation = await observeCheckout(folder);
      if (!observation) return unavailable;
      const git = await readGit(folder, observation.ownGit, signal);

      const latest = await manager.getProject(current.project.slug, ownerScope);
      if (!latest.ok || latest.project.id !== projectId) return changed;
      const freshFolder = await folderFor(latest.project);
      if (freshFolder?.directory !== folder.directory || (await observeCheckout(freshFolder))?.identity !== observation.identity) return changed;
      signal.throwIfAborted();

      const checkoutId = `checkout_${createHash("sha256")
        .update(JSON.stringify([ownerScope, computerId, projectId, folder.path, observation.identity])).digest("hex")}`;
      const ref = { projectId, computerId, checkoutId };
      const parsed = StudioHostedProjectCheckoutResponseSchema.safeParse({ project: {
        projectId, name: latest.project.name, homeComputerId: null, homeState: "unset",
        checkouts: [{ ...ref, runtimeProjectId: projectId, path: folder.path, git }],
        targets: [{ computerId, state: { status: "ready", checkouts: [ref] } }],
      } });
      return parsed.success ? { ok: true as const, value: parsed.data } : unavailable;
    } catch (error) {
      if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR") || isFsError(error, "ELOOP")) return changed;
      throw error;
    } finally { activeReads -= 1; }
  };
}
