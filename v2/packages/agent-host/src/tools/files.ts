import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SearchFilesResult, WorkspaceEntry } from "../chat.ts";
import { git } from "./exec.ts";
import { insertRanked, scoreQueryMatch, type Ranked } from "./ranking.ts";

const maxEntries = 50_000;
const resultLimit = 50;
const ttlMs = 30_000;
const maxCached = 16;
const skipped = new Set([".git", "node_modules", "dist", "target", ".next", ".turbo", "build", ".cache"]);

type Index = { readonly at: number; readonly entries: readonly WorkspaceEntry[]; readonly truncated: boolean };
const cache = new Map<string, Index>();

function withDirectories(files: readonly string[]): WorkspaceEntry[] {
  const directories = new Set<string>();
  for (const file of files) {
    let slash = file.lastIndexOf("/");
    while (slash > 0) {
      const directory = file.slice(0, slash);
      if (directories.has(directory)) break;
      directories.add(directory);
      slash = directory.lastIndexOf("/");
    }
  }
  return [
    ...[...directories].map((path) => ({ path, kind: "directory" as const })),
    ...files.map((path) => ({ path, kind: "file" as const })),
  ];
}

async function walk(root: string) {
  const files: string[] = [];
  const queue = [""];
  let truncated = false;
  while (queue.length > 0) {
    const relative = queue.shift() ?? "";
    let entries;
    try {
      entries = await readdir(join(root, relative), { withFileTypes: true });
    } catch (error) {
      if (error instanceof Error && "code" in error && ["EACCES", "EPERM", "ENOENT"].includes(String(error.code)))
        continue;
      throw error;
    }
    for (const entry of entries) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped.has(entry.name) && !entry.name.startsWith(".")) queue.push(path);
      } else if (entry.isFile()) files.push(path);
      if (files.length + queue.length >= maxEntries) {
        truncated = true;
        return { files, truncated };
      }
    }
  }
  return { files, truncated };
}

async function buildIndex(cwd: string): Promise<Index> {
  const listed = await git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], 64 * 1024 * 1024);
  if (listed.ok || listed.overflow) {
    const all = listed.stdout.split("\0").filter(Boolean);
    const files = [...new Set(all)].slice(0, maxEntries);
    return { at: Date.now(), entries: withDirectories(files), truncated: listed.overflow || all.length > maxEntries };
  }
  const walked = await walk(cwd);
  return { at: Date.now(), entries: withDirectories(walked.files), truncated: walked.truncated };
}

async function indexOf(cwd: string) {
  const cached = cache.get(cwd);
  if (cached && Date.now() - cached.at < ttlMs) {
    cache.delete(cwd);
    cache.set(cwd, cached);
    return cached;
  }
  const index = await buildIndex(cwd);
  cache.delete(cwd);
  cache.set(cwd, index);
  for (const key of cache.keys()) {
    if (cache.size <= maxCached) break;
    cache.delete(key);
  }
  return index;
}

function score(entry: WorkspaceEntry, query: string) {
  const path = entry.path.toLowerCase();
  const scores = [
    scoreQueryMatch({
      value: basename(path),
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", ".", " "],
    }),
    scoreQueryMatch({
      value: path,
      query,
      exactBase: 10,
      prefixBase: 12,
      boundaryBase: 14,
      includesBase: 16,
      fuzzyBase: 200,
    }),
  ].filter((value) => value !== null);
  return scores.length > 0 ? Math.min(...scores) : null;
}

export async function searchFiles(cwd: string, rawQuery: string): Promise<SearchFilesResult> {
  const index = await indexOf(cwd);
  const query = rawQuery
    .trim()
    .replace(/^(?:@|\.\/)+/, "")
    .toLowerCase();
  const ranked: Ranked<WorkspaceEntry>[] = [];
  for (const entry of index.entries) {
    const depth = entry.path.split("/").length;
    const value = query ? score(entry, query) : depth <= 2 ? depth * 10 + (entry.kind === "directory" ? 0 : 5) : null;
    if (value === null) continue;
    insertRanked(ranked, { item: entry, score: value, tieBreaker: entry.path }, resultLimit);
  }
  return { entries: ranked.map((entry) => entry.item), truncated: index.truncated };
}
