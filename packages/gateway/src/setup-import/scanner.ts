/**
 * Bring your setup scanner (spec 2798 §4.2 step 1): looks only in fixed roots under the owner's home,
 * never follows symlinks, stops at depth 8, 20,000 entries or the deadline, and returns counts only.
 * Every path goes through `resolveWithinHome`, so a root can never escape the home folder.
 */
import { lstat, opendir, readFile } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { DetectedTool, ImportSource } from "@matrix-os/contracts/setup-import";
import { hasSymlinkComponent } from "../app-files/paths.js";
import { resolveWithinHome } from "../path-security.js";
import { isImportCredentialFile } from "./redaction.js";

export const SCAN_MAX_DEPTH = 8;
export const SCAN_MAX_ENTRIES = 20_000;
export const SCAN_DEADLINE_MS = 10_000;
const CONFIG_MAX_BYTES = 1024 * 1024;
const CODEX_TRANSCRIPT = /(?:\.jsonl|^rollout-.+\.(?:json|jsonl\.zst))$/;
const CLAUDE_DESKTOP_TRANSCRIPT = /\/\.claude\/projects\/[^/]+\/.+\.jsonl$/;
const CLAUDE_DESKTOP_STORES = ["local-agent-mode-sessions", "claude-code-sessions"];

type CountKind = "sessions" | "skills" | "mcpJson" | "mcpToml";
interface Root { rel: string; count?: CountKind; pattern?: RegExp; pathPattern?: RegExp }
interface SourceSpec {
  source: ImportSource;
  label: string;
  noun: string;
  roots: Root[] | ((home: string, options: ScanOptions) => Root[]);
}
interface ScanOptions {
  deadlineMs?: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** Where each tool keeps its data (spec 2798 §4.1 mapping tables), relative to the home folder. */
export const SOURCES: readonly SourceSpec[] = [
  { source: "claude-code", label: "Claude Code", noun: "sessions", roots: claudeRoots },
  { source: "codex", label: "Codex CLI", noun: "sessions", roots: codexRoots },
  { source: "herdr", label: "Herdr", noun: "sessions", roots: [{ rel: ".config/herdr" }] },
  { source: "orca", label: "Orca", noun: "workspaces", roots: [{ rel: ".orca" }] },
  { source: "t3code", label: "t3code", noun: "threads", roots: [{ rel: ".t3/userdata" }] },
  { source: "cursor", label: "Cursor", noun: "agent transcripts", roots: cursorRoots },
  { source: "conductor", label: "Conductor", noun: "workspaces", roots: [{ rel: "conductor/workspaces" }] },
  { source: "opencode", label: "OpenCode", noun: "sessions", roots: [{ rel: ".local/share/opencode" }] },
  { source: "pi", label: "Pi", noun: "sessions", roots: piRoots },
  { source: "openclaw", label: "OpenClaw", noun: "sessions", roots: openClawRoots },
  { source: "antigravity", label: "Antigravity (agy)", noun: "conversations", roots: [{ rel: ".gemini/antigravity-cli/brain", count: "sessions", pattern: /\.(jsonl|json|md)$/ }] },
];

interface Budget { entries: number; deadline: number }

function configuredDir(home: string, path: string | undefined): string | undefined {
  if (!path || !isAbsolute(path)) return undefined;
  const resolved = resolveWithinHome(home, path);
  if (!resolved) return undefined;
  const suffix = relative(home, resolved);
  return suffix ? suffix.split(sep).join("/") : undefined;
}

function claudeRoots(home: string, options: ScanOptions): Root[] {
  const { env = process.env, platform = process.platform } = options;
  const xdg = configuredDir(home, env.XDG_CONFIG_HOME) ?? ".config";
  const cli = configuredDir(home, env.CLAUDE_CONFIG_DIR);
  const cliDirs = cli ? [cli] : [".claude", `${xdg}/claude`];
  const desktopDir = platform === "darwin" ? "Library/Application Support/Claude"
    : platform === "win32" ? `${configuredDir(home, env.APPDATA) ?? "AppData/Roaming"}/Claude`
    : `${xdg}/Claude`;
  return [
    ...cliDirs.map((dir): Root => ({ rel: `${dir}/projects`, count: "sessions", pattern: /\.jsonl$/ })),
    ...CLAUDE_DESKTOP_STORES.map((dir): Root => ({
      rel: `${desktopDir}/${dir}`, count: "sessions", pattern: /\.jsonl$/, pathPattern: CLAUDE_DESKTOP_TRANSCRIPT,
    })),
    { rel: ".claude/skills", count: "skills" },
    { rel: ".claude.json", count: "mcpJson" },
  ];
}

function codexRoots(home: string, { env = process.env }: ScanOptions): Root[] {
  const dir = configuredDir(home, env.CODEX_HOME) ?? ".codex";
  return [
    { rel: `${dir}/sessions`, count: "sessions", pattern: CODEX_TRANSCRIPT },
    { rel: `${dir}/archived_sessions`, count: "sessions", pattern: CODEX_TRANSCRIPT },
    { rel: `${dir}/skills`, count: "skills" },
    { rel: `${dir}/config.toml`, count: "mcpToml" },
  ];
}

function cursorRoots(home: string, { env = process.env }: ScanOptions): Root[] {
  const dir = configuredDir(home, env.CURSOR_CONFIG_DIR) ?? ".cursor";
  return [{ rel: `${dir}/projects`, count: "sessions", pattern: /\.(jsonl|txt)$/ }];
}

function piRoots(home: string, { env = process.env }: ScanOptions): Root[] {
  const pi = configuredDir(home, env.PI_CODING_AGENT_DIR) ?? ".pi/agent";
  const sessions = configuredDir(home, env.PI_CODING_AGENT_SESSION_DIR) ?? `${pi}/sessions`;
  const xdg = configuredDir(home, env.XDG_DATA_HOME) ?? ".local/share";
  const profileTranscript = /\/sessions\/.+\.jsonl$/;
  const ompSessions = [".omp/agent/sessions", `${xdg}/omp/sessions`];
  return [
    ...[sessions, ...ompSessions.filter((rel) => rel !== sessions)].map((rel): Root => ({
      rel, count: "sessions", pattern: /\.jsonl$/,
    })),
    ...[".omp/profiles", `${xdg}/omp/profiles`].map((rel): Root => ({
      rel, count: "sessions", pattern: /\.jsonl$/, pathPattern: profileTranscript,
    })),
  ];
}

function openClawRoots(home: string, { env = process.env }: ScanOptions): Root[] {
  const dir = configuredDir(home, env.OPENCLAW_STATE_DIR) ?? ".openclaw";
  return [
    { rel: `${dir}/agents`, count: "sessions", pattern: /\.jsonl$/, pathPattern: /^\/[^/]+\/sessions\/[^/]+\.jsonl$/ },
    { rel: `${dir}/workspace` },
  ];
}

/** Counts matching files below `dir`, skipping symlinks. Stops quietly when the budget runs out. */
export async function countFiles(dir: string, pattern: RegExp, budget: Budget, pathPattern?: RegExp): Promise<{ files: number; paths: string[] }> {
  const found = { files: 0, paths: [] as string[] };
  async function walk(current: string, depth: number): Promise<void> {
    if (depth > SCAN_MAX_DEPTH || budget.entries <= 0 || Date.now() > budget.deadline) return;
    let handle;
    try {
      handle = await opendir(current);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") console.warn("[setup-import] scan skipped a folder:", code ?? "unknown");
      return;
    }
    for await (const entry of handle) {
      budget.entries -= 1;
      if (budget.entries <= 0 || Date.now() > budget.deadline) break;
      if (entry.isSymbolicLink()) continue;
      const child = `${current}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(child, depth + 1);
      } else if (entry.isFile() && !isImportCredentialFile(entry.name) && pattern.test(entry.name)
        && (!pathPattern || pathPattern.test(`/${relative(dir, child).split(sep).join("/")}`))) {
        found.files += 1;
        if (found.paths.length < 10_000) found.paths.push(child);
      }
    }
  }
  await walk(dir, 0);
  return found;
}

async function countSkills(dir: string, budget: Budget): Promise<number> {
  const skills = await countFiles(dir, /^SKILL\.md$/, { entries: Math.min(budget.entries, 2_000), deadline: budget.deadline });
  budget.entries -= skills.files;
  return skills.files;
}

async function readSmallConfig(path: string): Promise<string | null> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > CONFIG_MAX_BYTES) return null;
    return await readFile(path, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[setup-import] config unreadable:", (error as NodeJS.ErrnoException).code ?? "unknown");
    return null;
  }
}

function countMcp(text: string | null, kind: "mcpJson" | "mcpToml"): number {
  if (!text) return 0;
  if (kind === "mcpToml") return (text.match(/^\s*\[mcp_servers\.[^\]]+\]\s*$/gm) ?? []).length;
  try {
    const parsed: unknown = JSON.parse(text);
    const servers = (parsed as { mcpServers?: unknown }).mcpServers;
    return servers && typeof servers === "object" ? Math.min(Object.keys(servers).length, 1_000) : 0;
  } catch (error: unknown) {
    console.warn("[setup-import] config is not JSON:", error instanceof Error ? error.name : "unknown");
    return 0;
  }
}

async function exists(home: string, relativePath: string, path: string): Promise<boolean> {
  try {
    if (await hasSymlinkComponent(home, relativePath)) return false;
    const info = await lstat(path);
    return !info.isSymbolicLink();
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[setup-import] root unreadable:", (error as NodeJS.ErrnoException).code ?? "unknown");
    return false;
  }
}

const n = (value: number) => value.toLocaleString("en-US");

export interface ScannedTool extends DetectedTool {
  /** Absolute transcript files, kept server-side for the import; never returned to clients. */
  transcriptFiles: string[];
}

/** Scan one home folder. Paths in the result are shown as `~/…`. */
export async function scanHome(home: string, options: ScanOptions = {}): Promise<ScannedTool[]> {
  const budget: Budget = { entries: SCAN_MAX_ENTRIES, deadline: Date.now() + (options.deadlineMs ?? SCAN_DEADLINE_MS) };
  const tools: ScannedTool[] = [];
  for (const spec of SOURCES) {
    const roots = typeof spec.roots === "function" ? spec.roots(home, options) : spec.roots;
    const counts = { sessions: 0, skills: 0, mcps: 0, livePanes: 0 };
    const transcriptFiles: string[] = [];
    let found = false;
    for (const root of roots) {
      const path = resolveWithinHome(home, root.rel);
      if (!path || !(await exists(home, root.rel, path))) continue;
      found = true;
      if (root.count === "sessions" && root.pattern) {
        const result = await countFiles(path, root.pattern, budget, root.pathPattern);
        counts.sessions += result.files;
        transcriptFiles.push(...result.paths);
      } else if (root.count === "skills") counts.skills += await countSkills(path, budget);
      else if (root.count === "mcpJson" || root.count === "mcpToml") counts.mcps += countMcp(await readSmallConfig(path), root.count);
    }
    const highlights = [
      counts.sessions > 0 ? `${n(counts.sessions)} ${spec.noun}` : null,
      counts.skills > 0 ? `${counts.skills} ${counts.skills === 1 ? "skill" : "skills"}` : null,
      counts.mcps > 0 ? `${counts.mcps} ${counts.mcps === 1 ? "MCP" : "MCPs"}` : null,
    ].filter((value): value is string => value !== null);
    tools.push({
      source: spec.source, label: spec.label, found, counts, highlights: found && highlights.length === 0 ? ["config found"] : highlights,
      paths: roots.slice(0, 4).map((root) => `~/${root.rel}`.slice(0, 256)), transcriptFiles,
    });
  }
  tools.push({ source: "generic", label: "Generic / any agent", found: false, counts: { sessions: 0, skills: 0, mcps: 0, livePanes: 0 }, highlights: [], paths: ["Any agent on disk"], transcriptFiles: [] });
  return tools;
}
