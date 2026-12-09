// Which coding agents This Mac's own shell can start, for the "+" menu's
// Installed / Not found line (Figma 25.1). It asks the same interactive login
// shell the agent terminal runs in, so PATH from `.zshrc` (fnm, nvm, Homebrew)
// counts exactly as it will when the agent starts.
import { execFile } from "node:child_process";
import { LocalTerminalAgentSchema, type LocalTerminalAgent } from "../../shared/local-terminals";

export type LocalAgentAvailability = Record<LocalTerminalAgent, boolean>;

type Run = (shell: string, args: string[], options: { env: Record<string, string>; timeoutMs: number; maxOutputBytes: number }) => Promise<string>;

const AGENTS = LocalTerminalAgentSchema.options;
const MARKER = "matrix-agent:";
// Static: no request data reaches the shell. Each found agent prints one marker line.
const SCRIPT = `for c in ${AGENTS.join(" ")}; do if command -v "$c" >/dev/null 2>&1; then printf '${MARKER}%s\\n' "$c"; fi; done`;
const TIMEOUT_MS = 8_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const FRESH_MS = 30_000;

const defaultRun: Run = (shell, args, options) => new Promise((resolve, reject) => {
  const child = execFile(shell, args, {
    env: options.env, timeout: options.timeoutMs, maxBuffer: options.maxOutputBytes, windowsHide: true,
  }, (error, stdout) => {
    if (error) { reject(error); return; }
    resolve(String(stdout));
  });
  child.stdin?.end();
});

function parse(stdout: string): LocalAgentAvailability {
  const found = new Set(stdout.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(MARKER)).map((line) => line.slice(MARKER.length)));
  return Object.fromEntries(AGENTS.map((agent) => [agent, found.has(agent)])) as LocalAgentAvailability;
}

export function createLocalAgentDetector(options: {
  shell: string;
  env: Record<string, string>;
  /** The app's own bin directory, first on PATH as in the agent terminal. */
  extraPath: string;
  run?: Run;
  now?: () => number;
}): () => Promise<LocalAgentAvailability> {
  const run = options.run ?? defaultRun;
  const now = options.now ?? Date.now;
  let cached: { at: number; value: LocalAgentAvailability } | null = null;
  let pending: Promise<LocalAgentAvailability> | null = null;
  const env = { ...options.env, PATH: `${options.extraPath}:${options.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin"}` };

  return () => {
    if (cached && now() - cached.at < FRESH_MS) return Promise.resolve(cached.value);
    pending ??= run(options.shell, ["-l", "-i", "-c", SCRIPT], { env, timeoutMs: TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT_BYTES })
      .then((stdout) => {
        const value = parse(stdout);
        cached = { at: now(), value };
        return value;
      })
      .finally(() => { pending = null; });
    return pending;
  };
}
