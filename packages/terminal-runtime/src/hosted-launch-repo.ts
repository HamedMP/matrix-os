import { execFile } from "node:child_process";
import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { TerminalTabSchema } from "@matrix-os/contracts";
import { studioRepoKeyFromRemote } from "@matrix-os/contracts/studio";

const exec = promisify(execFile);
const GIT_TIMEOUT_MS = 400;
const CONFIG_MAX_BYTES = 64 * 1024;

function isInside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

type HostedCheckoutOptions = { expectedCwd?: string; requireCheckoutRoot?: boolean };

async function findCheckout(homePath: string, launchCwd: string, options: HostedCheckoutOptions) {
  if (!isAbsolute(launchCwd) || /[\0\r\n]/.test(launchCwd)) return undefined;
  try {
    const [home, cwd] = await Promise.all([realpath(homePath), realpath(launchCwd)]);
    if (!isInside(home, cwd)) return undefined;
    if (options.expectedCwd !== undefined && await realpath(join(home, TerminalTabSchema.shape.cwd.parse(options.expectedCwd))) !== cwd) return undefined;
    const run = (args: string[]) => exec("/usr/bin/git", args, {
      cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 8_192,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CEILING_DIRECTORIES: dirname(home),
      },
    });
    const discovery = await run(["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"]);
    const [topPath, gitPath, commonPath, ...extra] = discovery.stdout.replace(/\n$/, "").split("\n");
    if (!topPath || !gitPath || !commonPath || extra.length
      || ![topPath, gitPath, commonPath].every(isAbsolute)) return undefined;
    const [checkout, gitDir, common] = await Promise.all([realpath(topPath), realpath(gitPath), realpath(commonPath)]);
    if (!isInside(home, checkout) || !isInside(checkout, cwd) || !isInside(home, gitDir) || !isInside(home, common)) return undefined;
    if (options.requireCheckoutRoot && checkout !== cwd) return undefined;
    return { checkout, gitDir, common, run };
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === "EACCES") {
      console.warn("[terminal-runtime] launch repository metadata unavailable");
    }
    return undefined;
  }
}

/** Use the verified Git worktree root even when the checkout has no origin. */
export async function readHostedCheckoutProof(homePath: string, launchCwd: string, expectedCwd: string) {
  const found = await findCheckout(homePath, launchCwd, { expectedCwd });
  if (!found) return undefined;
  const paths = [found.checkout, found.gitDir, found.common];
  try {
    const entries = await Promise.all(paths.map(path => stat(path, { bigint: true })));
    if (entries.some(entry => !entry.isDirectory())) return undefined;
    const identity = JSON.stringify(entries.map((entry, index) => [paths[index], `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`]));
    return { checkout: found.checkout, identity };
  } catch (error: unknown) {
    if (!["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    return undefined;
  }
}

/** Read the checkout's exact local origin at launch using the runtime's resolved cwd. */
export async function readHostedLaunchRepo(homePath: string, launchCwd: string, options: HostedCheckoutOptions = {}): Promise<string | undefined> {
  const found = await findCheckout(homePath, launchCwd, options);
  if (!found) return undefined;
  const { common, run } = found;

  try {
    const config = join(common, "config");
    const entry = await lstat(config);
    if (!entry.isFile() || entry.size > CONFIG_MAX_BYTES) return undefined;
    const { stdout } = await run(["config", "--file", config, "--no-includes", "--null", "--get-all", "remote.origin.url"]);
    const [origin, trailing, ...rest] = stdout.split("\0");
    if (!origin || trailing !== "" || rest.length !== 0) return undefined;
    return studioRepoKeyFromRemote(origin);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === "EACCES") {
      console.warn("[terminal-runtime] launch repository metadata unavailable");
    }
    return undefined;
  }
}
