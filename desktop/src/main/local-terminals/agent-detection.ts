// Which coding agents This computer can start, for the "+" menu's Installed / Not
// found line (Figma 25.1), and where. It asks the same interactive login shell
// the agent terminal runs in, so PATH from `.zshrc` counts exactly as it will
// when the agent starts. An agent that shell misses is then looked for in a
// fixed allowlist of version-manager folders under home: a global npm install
// stays with the Node version it was made under (fnm, nvm, mise), so changing
// the default Node hides it from the shell.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { LocalTerminalAgentSchema, type LocalTerminalAgent } from "../../shared/local-terminals";

export type LocalAgentAvailability = Record<LocalTerminalAgent, boolean>;
export interface LocalAgentDetection {
  agents: LocalAgentAvailability;
  /** For agents found only in a version manager's folder: that folder, to put first on the agent's PATH. */
  folders: Partial<Record<LocalTerminalAgent, string>>;
}

export type LocalAgentRead = (request?: { fresh?: boolean }) => Promise<LocalAgentDetection>;

type Run = (shell: string, args: string[], options: { env: Record<string, string>; timeoutMs: number; maxOutputBytes: number }) => Promise<string>;

const AGENTS = LocalTerminalAgentSchema.options;
const MARKER = "matrix-agent:";
// Static: no request data reaches the shell. Functions and aliases don't prove an executable is installed.
const SCRIPT = `for c in ${AGENTS.join(" ")}; do
  executable=$(command -v "$c" 2>/dev/null) || continue
  case "$executable" in
    /*) [ -f "$executable" ] && [ -x "$executable" ] && printf '${MARKER}%s\\n' "$c" ;;
  esac
done`;
const TIMEOUT_MS = 8_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const FRESH_MS = 30_000;
const MAX_VERSIONS = 32;

// Folders holding one Node version each (`<dir>/<version><bin>`), then plain bin folders. All under home.
const VERSIONED: ReadonlyArray<readonly [dir: string, bin: string]> = [
  [".local/share/fnm/node-versions", "installation/bin"],
  ["Library/Application Support/fnm/node-versions", "installation/bin"],
  [".fnm/node-versions", "installation/bin"],
  [".nvm/versions/node", "bin"],
  [".local/share/mise/installs/node", "bin"],
];
const PLAIN = [".volta/bin", ".asdf/shims", ".bun/bin", ".npm-global/bin", "Library/pnpm", ".local/share/pnpm"];

const defaultRun: Run = (shell, args, options) => new Promise((resolve, reject) => {
  const child = execFile(shell, args, {
    env: options.env, timeout: options.timeoutMs, maxBuffer: options.maxOutputBytes, windowsHide: true,
  }, (error, stdout) => {
    if (error) { reject(error); return; }
    resolve(String(stdout));
  });
  child.stdin?.end();
});

async function defaultList(dir: string): Promise<string[]> {
  try { return await readdir(dir); }
  catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") console.warn("[local-terminals] agent folder unreadable:", code ?? "unknown");
    return [];
  }
}

async function defaultIsExecutable(file: string): Promise<boolean> {
  try { await access(file, constants.X_OK); return (await stat(file)).isFile(); }
  catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT" && code !== "EACCES" && code !== "ENOTDIR") console.warn("[local-terminals] agent check failed:", code ?? "unknown");
    return false;
  }
}

function versionKey(name: string): number[] | null {
  const match = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/.exec(name);
  return match ? match.slice(1).map(Number) : null;
}

function newestFirst(names: string[]): string[] {
  return names.map((name) => ({ name, key: versionKey(name) }))
    .filter((entry): entry is { name: string; key: number[] } => entry.key !== null)
    .sort((a, b) => b.key[0]! - a.key[0]! || b.key[1]! - a.key[1]! || b.key[2]! - a.key[2]!)
    .slice(0, MAX_VERSIONS)
    .map((entry) => entry.name);
}

function parse(stdout: string): LocalAgentAvailability {
  const found = new Set(stdout.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(MARKER)).map((line) => line.slice(MARKER.length)));
  return Object.fromEntries(AGENTS.map((agent) => [agent, found.has(agent)])) as LocalAgentAvailability;
}

export function createLocalAgentDetector(options: {
  shell: string;
  env: Record<string, string>;
  /** The user's home; version-manager folders are looked for only under it. */
  home: string;
  /** The app's own bin directory, first on PATH as in the agent terminal. */
  extraPath: string;
  run?: Run;
  list?: (dir: string) => Promise<string[]>;
  isExecutable?: (file: string) => Promise<boolean>;
  now?: () => number;
}): LocalAgentRead {
  const run = options.run ?? defaultRun;
  const list = options.list ?? defaultList;
  const isExecutable = options.isExecutable ?? defaultIsExecutable;
  const now = options.now ?? Date.now;
  let cached: { at: number; value: LocalAgentDetection } | null = null;
  let pending: Promise<LocalAgentDetection> | null = null;
  const env = { ...options.env, PATH: `${options.extraPath}:${options.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin"}` };

  async function candidateFolders(): Promise<string[]> {
    // Login profiles can replace PATH. The launcher can prepend the installed binary's folder.
    const folders: string[] = [options.extraPath];
    for (const [dir, bin] of VERSIONED) {
      const root = join(options.home, dir);
      for (const version of newestFirst(await list(root))) folders.push(join(root, version, bin));
    }
    return [...folders, ...PLAIN.map((dir) => join(options.home, dir))];
  }

  async function detect(): Promise<LocalAgentDetection> {
    const agents = parse(await run(options.shell, ["-l", "-i", "-c", SCRIPT], { env, timeoutMs: TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT_BYTES }));
    const folders: LocalAgentDetection["folders"] = {};
    const missing = AGENTS.filter((agent) => !agents[agent]);
    if (missing.length === 0) return { agents, folders };
    for (const folder of await candidateFolders()) {
      for (const agent of missing) {
        if (folders[agent] || !(await isExecutable(join(folder, agent)))) continue;
        folders[agent] = folder;
        agents[agent] = true;
      }
    }
    return { agents, folders };
  }

  const probe = () => {
    pending ??= detect()
      .then((value) => { cached = { at: now(), value }; return value; })
      .finally(() => { pending = null; });
    return pending;
  };

  return async ({ fresh } = {}) => {
    if (fresh) {
      // An installer can finish while the ordinary catalog request is already in flight.
      // Let that observation settle, then use a probe that began after the install.
      if (pending) await Promise.allSettled([pending]);
      cached = null;
    } else if (cached && now() - cached.at < FRESH_MS) {
      return cached.value;
    }
    return probe();
  };
}
