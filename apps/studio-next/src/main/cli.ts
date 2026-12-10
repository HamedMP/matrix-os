import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { parseCliVersion } from "../shared/cli";

/**
 * The `matrix` CLI installed on this device (Settings · CLI, 3g.10). A Finder-launched app has a
 * short PATH, so the usual install prefixes are added. Bounded: 3 s, 4 KB of output, one run at a
 * time, the answer cached for a minute. Never throws; null means not installed (or not answering).
 */
const TIMEOUT_MS = 3_000;
const CACHE_MS = 60_000;

function searchPath(): string {
  const home = homedir();
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local/bin"), join(home, ".npm-global/bin"), join(home, ".bun/bin"), join(home, "Library/pnpm")];
  return [...new Set([...(process.env.PATH ?? "").split(delimiter).filter(Boolean), ...extra])].join(delimiter);
}

let cached: { at: number; value: string | null } | null = null;
let running: Promise<string | null> | null = null;

export function installedCliVersion(): Promise<string | null> {
  if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.value);
  if (running) return running;
  running = new Promise<string | null>((resolve) => {
    execFile("matrix", ["--version"], { timeout: TIMEOUT_MS, maxBuffer: 4096, windowsHide: true, env: { ...process.env, PATH: searchPath(), NO_COLOR: "1" } }, (error, stdout) => {
      if (error) {
        // ENOENT = not installed; anything else (timeout, exit code) is logged without output.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[studio] matrix --version failed:", (error as NodeJS.ErrnoException).code ?? error.name);
        resolve(null);
        return;
      }
      resolve(parseCliVersion(String(stdout)));
    });
  }).then((value) => {
    cached = { at: Date.now(), value };
    running = null;
    return value;
  });
  return running;
}
