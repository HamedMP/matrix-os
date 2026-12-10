import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const resumeFlags = {
  claude: "--resume",
  codex: "resume",
  opencode: "--session",
  pi: "--session",
  agy: "--conversation",
} as const;
export type MigrationAgent = keyof typeof resumeFlags;

export function migrationAgent(command: string): MigrationAgent | undefined {
  const name = basename(command.trim().split(/\s+/, 1)[0] ?? "");
  if (name === "antigravity") return "agy";
  if (Object.hasOwn(resumeFlags, name)) return name as MigrationAgent;
  // Node-based CLI scripts may appear as the foreground interpreter.
  if (name === "node" || name === "bun") {
    const script = command.match(/(?:^|\/)(claude|codex|opencode|pi|agy)(?:\s|$)/)?.[1];
    if (script) return script as MigrationAgent;
    if (command.includes("/pi-coding-agent/")) return "pi";
  }
  return undefined;
}

export function agentResumeArgv(agent: MigrationAgent, id?: string): string[] {
  return id ? [agent, resumeFlags[agent], id] : [agent];
}

type Session = { id: string; cwd: string; timestamp: number };
const MAX_ENTRIES = 8_192;
const MAX_HEADER_BYTES = 64 * 1024;
const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,255}$/;

function session(value: unknown, fallbackTime: number): Session | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (row.type === "session_meta") return session(row.payload, fallbackTime);
  const id = row.sessionId ?? row.id ?? row.conversationId;
  const cwd = row.cwd ?? row.directory ?? row.workspacePath;
  const timestamp = row.timestamp ?? row.updatedAt ?? row.updated ?? (row.time as { updated?: unknown } | undefined)?.updated;
  const ms = typeof timestamp === "number" ? timestamp : typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  if (typeof id !== "string" || !SAFE_ID.test(id) || typeof cwd !== "string") return undefined;
  return { id, cwd, timestamp: Number.isFinite(ms) ? ms : fallbackTime };
}

function sessionRoots(agent: MigrationAgent, home: string, env: NodeJS.ProcessEnv): string[] {
  switch (agent) {
    case "claude": return [join(env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "projects")];
    case "codex": return [join(env.CODEX_HOME ?? join(home, ".codex"), "sessions")];
    case "pi": return [env.PI_CODING_AGENT_SESSION_DIR ?? join(env.PI_CODING_AGENT_DIR ?? join(home, ".pi", "agent"), "sessions")];
    case "opencode": return [join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "opencode", "storage", "session")];
    case "agy": return [];
  }
}

async function latestLocalSession(agent: MigrationAgent, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Session | undefined> {
  const roots = sessionRoots(agent, env.HOME ?? cwd, env);
  let entries = 0;
  let latest: Session | undefined;
  async function visit(root: string, depth: number): Promise<void> {
    if (depth > 6 || entries >= MAX_ENTRIES) return;
    try {
      if (!(await lstat(root)).isDirectory()) return;
      for await (const entry of await opendir(root)) {
        signal?.throwIfAborted();
        if (++entries > MAX_ENTRIES) break;
        const path = join(root, entry.name);
        if (entry.isDirectory()) { await visit(path, depth + 1); continue; }
        if (!entry.isFile() || !/\.jsonl?$/.test(entry.name)) continue;
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const info = await handle.stat();
          if (!info.isFile()) continue;
          const buffer = Buffer.alloc(Math.min(info.size, MAX_HEADER_BYTES));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          const text = buffer.toString("utf8", 0, bytesRead);
          const lines = entry.name.endsWith(".jsonl") ? text.split("\n", 16) : [text];
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const found = session(JSON.parse(line), info.mtimeMs);
              if (found?.cwd === cwd && (!latest || found.timestamp > latest.timestamp)) latest = found;
            } catch (error) {
              if (!(error instanceof SyntaxError)) throw error;
            }
          }
        } finally { await handle.close(); }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const root of roots) await visit(root, 0);
  return latest;
}

async function antigravityConversation(home: string, cwd: string): Promise<string | undefined> {
  const path = join(home, ".gemini", "antigravity-cli", "cache", "last_conversations.json");
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_HEADER_BYTES) return undefined;
      const buffer = Buffer.alloc(info.size);
      const { bytesRead } = await file.read(buffer, 0, info.size, 0);
      const values: unknown = JSON.parse(buffer.toString("utf8", 0, bytesRead));
      if (!values || typeof values !== "object" || !Object.hasOwn(values, cwd)) return undefined;
      const id = (values as Record<string, unknown>)[cwd];
      return typeof id === "string" && SAFE_ID.test(id) ? id : undefined;
    } finally { await file.close(); }
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function resolveAgentResume(agent: MigrationAgent, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  let latest = await latestLocalSession(agent, cwd, env, signal);
  if (agent === "opencode") {
    // Current OpenCode keeps sessions in its own database. Use its read-only CLI.
    try {
      const { stdout } = await run("opencode", ["session", "list", "--format", "json", "--max-count", "1000"], {
        env, cwd, signal, timeout: 5_000, maxBuffer: 1024 * 1024,
      });
      const rows: unknown = JSON.parse(stdout);
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const found = session(row, 0);
          if (found?.cwd === cwd && (!latest || found.timestamp > latest.timestamp)) latest = found;
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      console.warn("[terminal-runtime] OpenCode session list unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }
  const id = agent === "agy" ? await antigravityConversation(env.HOME ?? cwd, cwd) : latest?.id;
  return id
    ? { argv: agentResumeArgv(agent, id), resumed: true }
    : { argv: agentResumeArgv(agent), resumed: false, notice: "No matching agent session found · started fresh" };
}
