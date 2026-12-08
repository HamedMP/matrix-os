import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import {
  TEXT_SEARCH_DEADLINE_MS,
  TEXT_SEARCH_MAX_MATCHES,
  type FilesTextSearchMatch,
  type FilesTextSearchResult,
} from "@matrix-os/contracts";
import { isLexicallyDeniedFileApiPath, resolveWithinHome } from "../path-security.js";

/**
 * F-16 project text search (spec 2787 B6): ripgrep (linear-time regex, `--`
 * before the pattern so it is never read as a flag), a 3 s deadline and at
 * most 2,000 matches. Without ripgrep a bounded literal search runs instead;
 * a regex then answers "needs ripgrep" rather than risking a backtracking
 * engine on owner data.
 */

const SKIP = ["!.git", "!node_modules", "!.trash", "!data/browser-profiles", "!data/app-gallery-staging", "!system/notifications.json", "!system/coding-agents/notification-preferences"];
const SKIP_DIRS = new Set([".git", "node_modules", ".trash", ".next", "dist"]);
const MAX_LINE = 500;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FILES_SCANNED = 20_000;

export interface TextSearchOptions {
  q: string;
  path: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export class TextSearchPathError extends Error {
  constructor() {
    super("Invalid search path");
    this.name = "TextSearchPathError";
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function literalMatcher(options: TextSearchOptions): (line: string) => Array<[number, number]> {
  const pattern = new RegExp(`${options.wholeWord ? "\\b" : ""}${escapeRegex(options.q)}${options.wholeWord ? "\\b" : ""}`, options.caseSensitive ? "g" : "gi");
  return (line) => {
    const ranges: Array<[number, number]> = [];
    for (const match of line.matchAll(pattern)) {
      if (match.index === undefined || ranges.length >= 50) break;
      ranges.push([match.index, match.index + match[0].length]);
    }
    return ranges;
  };
}

function clip(text: string): string {
  return text.length > MAX_LINE ? text.slice(0, MAX_LINE) : text;
}

export function createTextSearch(homePath: string, deps: { rgPath?: string; now?: () => number } = {}) {
  const rg = deps.rgPath ?? "rg";
  const now = deps.now ?? Date.now;

  function root(path: string): string {
    const resolved = resolveWithinHome(homePath, path || ".");
    if (!resolved || (path && isLexicallyDeniedFileApiPath(homePath, path))) throw new TextSearchPathError();
    return resolved;
  }

  function collect(files: Map<string, FilesTextSearchMatch[]>, path: string, match: FilesTextSearchMatch): boolean {
    if (isLexicallyDeniedFileApiPath(homePath, path)) return true;
    const list = files.get(path) ?? [];
    list.push(match);
    files.set(path, list);
    return true;
  }

  function result(engine: "ripgrep" | "basic", files: Map<string, FilesTextSearchMatch[]>, total: number, truncated: boolean, timedOut: boolean): FilesTextSearchResult {
    return { status: "ok", engine, files: [...files].map(([path, matches]) => ({ path, matches })), total, truncated, timedOut };
  }

  function withRipgrep(options: TextSearchOptions, searchRoot: string): Promise<FilesTextSearchResult | "missing"> {
    return new Promise((resolvePromise) => {
      const args = ["--json", "--line-number", "--max-filesize", "1M", "--max-columns", String(MAX_LINE), "--no-follow",
        ...(options.caseSensitive ? ["--case-sensitive"] : ["--ignore-case"]),
        ...(options.wholeWord ? ["--word-regexp"] : []),
        ...(options.regex ? [] : ["--fixed-strings"]),
        ...SKIP.flatMap((glob) => ["--glob", glob]),
        "--regexp", options.q, "--", searchRoot];
      const child = spawn(rg, args, { cwd: homePath, stdio: ["ignore", "pipe", "ignore"] });
      const files = new Map<string, FilesTextSearchMatch[]>();
      let total = 0;
      let truncated = false;
      let timedOut = false;
      let done = false;
      const finish = (value: FilesTextSearchResult | "missing") => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (child.exitCode === null) child.kill("SIGKILL");
        resolvePromise(value);
      };
      const timer = setTimeout(() => { timedOut = true; finish(result("ripgrep", files, total, truncated, true)); }, TEXT_SEARCH_DEADLINE_MS);
      child.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") finish("missing");
        else {
          console.warn("[text-search] ripgrep failed:", error.name);
          finish(result("ripgrep", files, total, truncated, timedOut));
        }
      });
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        if (done) return;
        let event: { type?: string; data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string }; submatches?: Array<{ start: number; end: number }> } };
        try {
          event = JSON.parse(line);
        } catch (error: unknown) {
          if (error instanceof SyntaxError) return;
          throw error;
        }
        if (event.type !== "match" || !event.data?.path?.text || typeof event.data.line_number !== "number") return;
        const path = relative(homePath, event.data.path.text).split(sep).join("/");
        const text = clip((event.data.lines?.text ?? "").replace(/\r?\n$/, ""));
        const ranges = (event.data.submatches ?? []).slice(0, 50).map((submatch) => [submatch.start, submatch.end] as [number, number])
          .filter(([start]) => start < text.length);
        collect(files, path, { line: event.data.line_number, text, ranges });
        total += 1;
        if (total >= TEXT_SEARCH_MAX_MATCHES) { truncated = true; finish(result("ripgrep", files, total, true, timedOut)); }
      });
      child.on("close", () => finish(result("ripgrep", files, total, truncated, timedOut)));
    });
  }

  async function basic(options: TextSearchOptions, searchRoot: string): Promise<FilesTextSearchResult> {
    if (options.regex) return { status: "unavailable", reason: "regex_needs_ripgrep" };
    const matcher = literalMatcher(options);
    const deadline = now() + TEXT_SEARCH_DEADLINE_MS;
    const files = new Map<string, FilesTextSearchMatch[]>();
    let total = 0;
    let scanned = 0;
    const queue = [searchRoot];
    while (queue.length > 0) {
      if (now() > deadline) return result("basic", files, total, false, true);
      const dir = queue.shift()!;
      let handle;
      try { handle = await opendir(dir); } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOTDIR") continue;
        throw error;
      }
      for await (const entry of handle) {
        const full = join(dir, entry.name);
        const rel = relative(homePath, full).split(sep).join("/");
        if (entry.isSymbolicLink() || SKIP_DIRS.has(entry.name) || isLexicallyDeniedFileApiPath(homePath, rel)) continue;
        if (entry.isDirectory()) { queue.push(full); continue; }
        if (!entry.isFile() || ++scanned > MAX_FILES_SCANNED) continue;
        const info = await lstat(full);
        if (info.size > MAX_FILE_BYTES) continue;
        let lineNumber = 0;
        const reader = createInterface({ input: createReadStream(full, { encoding: "utf8" }) });
        for await (const line of reader) {
          lineNumber += 1;
          if (line.includes("\u0000")) break;
          const ranges = matcher(line);
          if (ranges.length === 0) continue;
          const text = clip(line);
          collect(files, rel, { line: lineNumber, text, ranges: ranges.filter(([start]) => start < text.length) });
          total += 1;
          if (total >= TEXT_SEARCH_MAX_MATCHES) { reader.close(); return result("basic", files, total, true, false); }
          if (now() > deadline) { reader.close(); return result("basic", files, total, false, true); }
        }
      }
    }
    return result("basic", files, total, false, false);
  }

  return {
    async search(options: TextSearchOptions): Promise<FilesTextSearchResult> {
      const searchRoot = root(options.path);
      const viaRipgrep = await withRipgrep(options, searchRoot);
      return viaRipgrep === "missing" ? basic(options, searchRoot) : viaRipgrep;
    },
  };
}
