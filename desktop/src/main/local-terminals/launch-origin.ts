import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { studioRepoKeyFromRemote } from "@matrix-os/contracts/studio";

export const TERMINAL_LAUNCH_REPO_LABEL = "matrix.launch.repo";
const exec = promisify(execFile);

/** Read the selected checkout's own config once, before launch. This never contacts the remote. */
export async function nativeTerminalLaunchRepo(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await exec("/usr/bin/git", ["config", "--local", "--no-includes", "--get", "remote.origin.url"], {
      cwd, timeout: 400, maxBuffer: 2048,
      env: { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
    });
    return studioRepoKeyFromRemote(stdout);
  } catch (error: unknown) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code === "EACCES") console.warn("[local-terminals] cannot read checkout origin");
    return undefined;
  }
}
