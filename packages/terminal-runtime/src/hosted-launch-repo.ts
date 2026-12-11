import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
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

/** Read the checkout's exact local origin at launch using the runtime's resolved cwd. */
export async function readHostedLaunchRepo(homePath: string, launchCwd: string, options: { expectedCwd?: string; requireCheckoutRoot?: boolean } = {}): Promise<string | undefined> {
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
