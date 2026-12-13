import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { StudioCheckoutGitSchema, type StudioCheckoutGit } from "@matrix-os/contracts/studio";

const exec = promisify(execFile);
const unavailable: StudioCheckoutGit = { branch: null, ahead: null, behind: null, status: "unavailable" };
const notGit: StudioCheckoutGit = { ...unavailable, status: "not_git" };

function isOutsideRepository(error: unknown): boolean {
  return error instanceof Error && "stderr" in error && typeof error.stderr === "string"
    && error.stderr.startsWith("fatal: not a git repository");
}

function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Inherited Git overrides can redirect the probe to a different index or checkout.
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
  Object.assign(env, { LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_OPTIONAL_LOCKS: "0" });
  return env;
}

export async function readNativeCheckoutProvenance(directory: string, signal?: AbortSignal) {
  try {
    const { stdout } = await exec("git", [
      "rev-parse", "--path-format=absolute", "--absolute-git-dir", "--git-common-dir", "--show-toplevel",
    ], {
      cwd: directory, timeout: 5000, maxBuffer: 8 * 1024, encoding: "utf8", signal, env: gitEnvironment(),
    });
    const [gitDirectory, commonDirectory, worktreeRoot, ...extra] = stdout.trimEnd().split("\n");
    if (!gitDirectory || !commonDirectory || !worktreeRoot || extra.length > 0) return { status: "unavailable" as const };
    return { status: "git" as const, gitDirectory, commonDirectory, worktreeRoot };
  } catch (error: unknown) {
    signal?.throwIfAborted();
    return { status: isOutsideRepository(error) ? "not_git" as const : "unavailable" as const };
  }
}

/** Read the checkout selected by the host. The caller must verify its canonical directory and computer first. */
export async function readNativeCheckoutGit(directory: string, signal?: AbortSignal): Promise<StudioCheckoutGit> {
  let stdout: string;
  try {
    ({ stdout } = await exec("git", [
      "--no-optional-locks", "-c", "core.fsmonitor=false",
      "status", "--porcelain=v2", "--branch", "-z", "--ignore-submodules=all",
    ], { cwd: directory, timeout: 5000, maxBuffer: 1024 * 1024, encoding: "utf8", signal, env: gitEnvironment() }));
  } catch (error: unknown) {
    signal?.throwIfAborted();
    return isOutsideRepository(error) ? notGit : unavailable;
  }

  let branch: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  let dirty = false;
  // Porcelain v2 puts all branch headers before the first path record, including with -z.
  for (const record of stdout.split("\0")) {
    if (!record) continue;
    if (!record.startsWith("# ")) {
      dirty = true;
      break;
    }
    if (record.startsWith("# branch.head ")) {
      const head = record.slice("# branch.head ".length);
      if (head !== "(detached)" && head !== "(unknown)") branch = head;
    } else if (record.startsWith("# branch.ab ")) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    }
  }
  const result = StudioCheckoutGitSchema.safeParse({ branch, ahead, behind, status: dirty ? "dirty" : "clean" });
  return result.success ? result.data : unavailable;
}
