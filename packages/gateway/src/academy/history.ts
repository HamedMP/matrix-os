import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { HistorySource } from "@matrix-os/contracts/academy";

/**
 * Agent session history already on this Matrix computer (spec 2796 §6, Q2: history lives on the owner's
 * computer). Counts and sizes only; file contents are never read here. The scan is bounded in depth and
 * entries so a huge history cannot stall the gateway.
 */
export const HISTORY_SOURCES = [
  { id: "claude-code", label: "Claude Code", dir: ".claude/projects", ext: ".jsonl" },
  { id: "codex", label: "Codex", dir: ".codex/sessions", ext: ".jsonl" },
] as const;

export const MAX_SCANNED_ENTRIES = 20_000;
const MAX_DEPTH = 4;

interface Tally { sessions: number; bytes: number; oldest: number | null; seen: number }

async function scan(dir: string, ext: string, depth: number, tally: Tally): Promise<void> {
  if (depth > MAX_DEPTH || tally.seen >= MAX_SCANNED_ENTRIES) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") return;
    throw error;
  }
  for (const entry of entries) {
    if (tally.seen >= MAX_SCANNED_ENTRIES) return;
    tally.seen += 1;
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) await scan(path, ext, depth + 1, tally);
    else if (entry.isFile() && entry.name.endsWith(ext)) {
      const stats = await lstat(path);
      tally.sessions += 1;
      tally.bytes += stats.size;
      tally.oldest = tally.oldest === null ? stats.mtimeMs : Math.min(tally.oldest, stats.mtimeMs);
    }
  }
}

export async function scanHistorySources(agentHome: string): Promise<HistorySource[]> {
  const found: HistorySource[] = [];
  for (const source of HISTORY_SOURCES) {
    const tally: Tally = { sessions: 0, bytes: 0, oldest: null, seen: 0 };
    await scan(join(agentHome, source.dir), source.ext, 0, tally);
    if (tally.sessions === 0) continue;
    found.push({
      id: source.id, label: source.label, sessions: tally.sessions, bytes: tally.bytes,
      since: tally.oldest === null ? null : new Date(tally.oldest).toISOString(), selected: true,
    });
  }
  return found;
}
