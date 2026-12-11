/**
 * Bring your setup scanner (spec 2798 §4.2 step 1): looks only in fixed roots under the owner's home,
 * never follows symlinks, stops at depth 8, 20,000 entries or the deadline, and returns counts only.
 * Every path goes through `resolveWithinHome`, so a root can never escape the home folder.
 */
import { lstat, opendir, readFile } from "node:fs/promises";
import type { DetectedTool, ImportSource } from "@matrix-os/contracts/setup-import";
import { resolveWithinHome } from "../path-security.js";
import { listOpenCodeHistory } from "./opencode-history.js";
import { isImportCredentialFile } from "./redaction.js";

export const SCAN_MAX_DEPTH = 8;
export const SCAN_MAX_ENTRIES = 20_000;
export const SCAN_DEADLINE_MS = 10_000;
const CONFIG_MAX_BYTES = 1024 * 1024;

type CountKind = "sessions" | "skills" | "mcpJson" | "mcpToml";
interface Root { rel: string; count?: CountKind; pattern?: RegExp }
interface SourceSpec { source: ImportSource; label: string; noun: string; roots: Root[] }

/** Where each tool keeps its data (spec 2798 §4.1 mapping tables), relative to the home folder. */
export const SOURCES: readonly SourceSpec[] = [
  { source: "claude-code", label: "Claude Code", noun: "sessions", roots: [{ rel: ".claude/projects", count: "sessions", pattern: /\.jsonl$/ }, { rel: ".claude/skills", count: "skills" }, { rel: ".claude.json", count: "mcpJson" }] },
  { source: "codex", label: "Codex CLI", noun: "sessions", roots: [{ rel: ".codex/sessions", count: "sessions", pattern: /\.jsonl$/ }, { rel: ".codex/skills", count: "skills" }, { rel: ".codex/config.toml", count: "mcpToml" }] },
  { source: "herdr", label: "Herdr", noun: "sessions", roots: [{ rel: ".config/herdr" }] },
  { source: "orca", label: "Orca", noun: "workspaces", roots: [{ rel: ".orca" }] },
  { source: "t3code", label: "t3code", noun: "threads", roots: [{ rel: ".t3/userdata" }] },
  { source: "cursor", label: "Cursor", noun: "agent transcripts", roots: [{ rel: ".cursor/projects", count: "sessions", pattern: /\.(jsonl|txt)$/ }] },
  { source: "conductor", label: "Conductor", noun: "workspaces", roots: [{ rel: "conductor/workspaces" }] },
  { source: "opencode", label: "OpenCode", noun: "sessions", roots: [{ rel: ".local/share/opencode" }] },
  { source: "pi", label: "Pi", noun: "sessions", roots: [{ rel: ".pi/agent/sessions", count: "sessions", pattern: /\.jsonl$/ }] },
  { source: "openclaw", label: "OpenClaw", noun: "sessions", roots: [{ rel: ".openclaw/workspace" }] },
  { source: "antigravity", label: "Antigravity (agy)", noun: "conversations", roots: [{ rel: ".gemini/antigravity-cli/brain", count: "sessions", pattern: /\.(jsonl|json|md)$/ }] },
];

interface Budget { entries: number; deadline: number }

/** Counts matching files below `dir`, lstat-only, skipping symlinks. Stops quietly when the budget runs out. */
export async function countFiles(dir: string, pattern: RegExp, budget: Budget, depth = 0): Promise<{ files: number; paths: string[] }> {
  const found = { files: 0, paths: [] as string[] };
  if (depth > SCAN_MAX_DEPTH || budget.entries <= 0 || Date.now() > budget.deadline) return found;
  let handle;
  try {
    handle = await opendir(dir);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR") {
      console.warn("[setup-import] scan skipped a folder:", (error as NodeJS.ErrnoException).code ?? "unknown");
    }
    return found;
  }
  for await (const entry of handle) {
    budget.entries -= 1;
    if (budget.entries <= 0 || Date.now() > budget.deadline) break;
    if (entry.isSymbolicLink()) continue;
    const child = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      const nested = await countFiles(child, pattern, budget, depth + 1);
      found.files += nested.files;
      for (const path of nested.paths) if (found.paths.length < 10_000) found.paths.push(path);
    } else if (entry.isFile() && !isImportCredentialFile(entry.name) && pattern.test(entry.name)) {
      found.files += 1;
      if (found.paths.length < 10_000) found.paths.push(child);
    }
  }
  return found;
}

async function countSkills(dir: string, budget: Budget): Promise<number> {
  const skills = await countFiles(dir, /^SKILL\.md$/, { entries: Math.min(budget.entries, 2_000), deadline: budget.deadline }, 0);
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

async function exists(path: string): Promise<boolean> {
  try {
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
  /** Source IDs in the owner-local OpenCode store. Preview responses expose only the count. */
  openCodeSessions?: string[];
}

/** Scan one home folder. Paths in the result are shown as `~/…`. */
export async function scanHome(home: string, options: { deadlineMs?: number } = {}): Promise<ScannedTool[]> {
  const budget: Budget = { entries: SCAN_MAX_ENTRIES, deadline: Date.now() + (options.deadlineMs ?? SCAN_DEADLINE_MS) };
  const tools: ScannedTool[] = [];
  for (const spec of SOURCES) {
    const counts = { sessions: 0, skills: 0, mcps: 0, livePanes: 0 };
    const transcriptFiles: string[] = [];
    let found = false;
    for (const root of spec.roots) {
      const path = resolveWithinHome(home, root.rel);
      if (!path || !(await exists(path))) continue;
      found = true;
      if (root.count === "sessions" && root.pattern) {
        const result = await countFiles(path, root.pattern, budget);
        counts.sessions += result.files;
        transcriptFiles.push(...result.paths);
      } else if (root.count === "skills") counts.skills += await countSkills(path, budget);
      else if (root.count === "mcpJson" || root.count === "mcpToml") counts.mcps += countMcp(await readSmallConfig(path), root.count);
    }
    const openCodeSessions = spec.source === "opencode" && found ? await listOpenCodeHistory(home, budget.deadline) : undefined;
    if (openCodeSessions) counts.sessions = openCodeSessions.length;
    const highlights = [
      counts.sessions > 0 ? `${n(counts.sessions)} ${spec.noun}` : null,
      counts.skills > 0 ? `${counts.skills} ${counts.skills === 1 ? "skill" : "skills"}` : null,
      counts.mcps > 0 ? `${counts.mcps} ${counts.mcps === 1 ? "MCP" : "MCPs"}` : null,
    ].filter((value): value is string => value !== null);
    tools.push({
      source: spec.source, label: spec.label, found, counts, highlights: found && highlights.length === 0 ? ["config found"] : highlights,
      paths: spec.roots.slice(0, 4).map((root) => `~/${root.rel}`), transcriptFiles,
      ...(openCodeSessions ? { openCodeSessions } : {}),
    });
  }
  tools.push({ source: "generic", label: "Generic / any agent", found: false, counts: { sessions: 0, skills: 0, mcps: 0, livePanes: 0 }, highlights: [], paths: ["Any agent on disk"], transcriptFiles: [] });
  return tools;
}
