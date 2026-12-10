import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { lstat, opendir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import {
  TEXT_SEARCH_DEADLINE_MS,
  TEXT_SEARCH_MAX_MATCHES,
  type FilesTextSearchMatch,
  type FilesTextSearchResult,
} from "@matrix-os/contracts";
import { filesRootExclusionPaths, isDeniedFileApiPath, isLexicallyDeniedFileApiPath, resolveWithinHome } from "../path-security.js";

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

/** The JS string offset of a UTF-8 byte offset into `text`. */
export function utf16Offset(text: string, byteOffset: number): number {
  const bytes = Buffer.from(text, "utf8");
  return bytes.subarray(0, Math.min(byteOffset, bytes.length)).toString("utf8").length;
}

function clip(text: string): string {
  return text.length > MAX_LINE ? text.slice(0, MAX_LINE) : text;
}

/** A path as a ripgrep glob that matches only itself (MATRIX_FILES_EXCLUDE may hold any name). */
export function escapeGlobLiteral(path: string): string {
  return path.replace(/[\\*?[\]{}!]/g, (char) => `\\${char}`);
}

export function createTextSearch(homePath: string, deps: { rgPath?: string; now?: () => number } = {}) {
  const rg = deps.rgPath ?? "rg";
  const now = deps.now ?? Date.now;

  /** The real (symlink-free) search root, checked to stay inside the real home before any engine opens it. */
  async function root(path: string): Promise<{ searchRoot: string; base: string }> {
    const resolved = resolveWithinHome(homePath, path || ".");
    if (!resolved || (path && isLexicallyDeniedFileApiPath(homePath, path))) throw new TextSearchPathError();
    let real: string;
    let realHome: string;
    try {
      [real, realHome] = await Promise.all([realpath(resolved), realpath(homePath)]);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") throw new TextSearchPathError();
      throw error;
    }
    if (real !== realHome && !real.startsWith(`${realHome}${sep}`)) throw new TextSearchPathError();
    const realRelative = relative(realHome, real).split(sep).join("/");
    if (realRelative && isLexicallyDeniedFileApiPath(homePath, realRelative)) throw new TextSearchPathError();
    return { searchRoot: real, base: realHome };
  }

  function collect(files: Map<string, FilesTextSearchMatch[]>, path: string, match: FilesTextSearchMatch): boolean {
    // Every engine's hits pass the resolved deny checks too (private paths, D9 exclusions, links into them).
    if (isDeniedFileApiPath(homePath, path)) return true;
    if (isLexicallyDeniedFileApiPath(homePath, path)) return true;
    const list = files.get(path) ?? [];
    list.push(match);
    files.set(path, list);
    return true;
  }

  function result(engine: "ripgrep" | "basic", files: Map<string, FilesTextSearchMatch[]>, total: number, truncated: boolean, timedOut: boolean): FilesTextSearchResult {
    return { status: "ok", engine, files: [...files].map(([path, matches]) => ({ path, matches })), total, truncated, timedOut };
  }

  function withRipgrep(options: TextSearchOptions, searchRoot: string, base: string): Promise<FilesTextSearchResult | "missing"> {
    return new Promise((resolvePromise) => {
      const args = ["--json", "--line-number", "--max-filesize", "1M", "--max-columns", String(MAX_LINE), "--no-follow",
        ...(options.caseSensitive ? ["--case-sensitive"] : ["--ignore-case"]),
        ...(options.wholeWord ? ["--word-regexp"] : []),
        ...(options.regex ? [] : ["--fixed-strings"]),
        ...SKIP.flatMap((glob) => ["--glob", glob]),
        // D9: an account-home root's excluded folders are never read (case-insensitive, like the path checks).
        ...filesRootExclusionPaths(homePath).flatMap((path) => ["--iglob", `!${escapeGlobLiteral(path)}`, "--iglob", `!${escapeGlobLiteral(path)}/**`]),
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
        const path = relative(base, event.data.path.text).split(sep).join("/");
        const fullLine = (event.data.lines?.text ?? "").replace(/\r?\n$/, "");
        const text = clip(fullLine);
        // ripgrep reports UTF-8 byte offsets; the client highlights JS string (UTF-16) offsets.
        const ranges = (event.data.submatches ?? []).slice(0, 50).map((submatch) => [utf16Offset(fullLine, submatch.start), utf16Offset(fullLine, submatch.end)] as [number, number])
          .filter(([start]) => start < text.length);
        collect(files, path, { line: event.data.line_number, text, ranges });
        total += 1;
        if (total >= TEXT_SEARCH_MAX_MATCHES) { truncated = true; finish(result("ripgrep", files, total, true, timedOut)); }
      });
      // ripgrep exits 1 for "no matches" and 2 for an error (such as an invalid regex): an error is never an empty result.
      child.on("close", (code) => finish(code === 2 && total === 0 && !timedOut
        ? { status: "unavailable", reason: "search_failed" }
        : result("ripgrep", files, total, truncated, timedOut)));
    });
  }

  async function basic(options: TextSearchOptions, searchRoot: string, base: string): Promise<FilesTextSearchResult> {
    if (options.regex) return { status: "unavailable", reason: "regex_needs_ripgrep" };
    const matcher = literalMatcher(options);
    const deadline = now() + TEXT_SEARCH_DEADLINE_MS;
    const files = new Map<string, FilesTextSearchMatch[]>();
    let total = 0;
    let scanned = 0;
    const queue = [searchRoot];
    while (queue.length > 0) {
      if (now() > deadline) return result("basic", files, total, false, true);
      if (scanned >= MAX_FILES_SCANNED) return result("basic", files, total, true, false);
      const dir = queue.shift()!;
      let handle;
      try { handle = await opendir(dir); } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOTDIR") continue;
        throw error;
      }
      for await (const entry of handle) {
        // The deadline holds inside a huge folder too, and before every read.
        if (now() > deadline) return result("basic", files, total, false, true);
        const full = join(dir, entry.name);
        const rel = relative(base, full).split(sep).join("/");
        if (entry.isSymbolicLink() || SKIP_DIRS.has(entry.name) || isLexicallyDeniedFileApiPath(homePath, rel)) continue;
        if (entry.isDirectory()) { queue.push(full); continue; }
        if (!entry.isFile()) continue;
        if (++scanned > MAX_FILES_SCANNED) return result("basic", files, total, true, false);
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
      const { searchRoot, base } = await root(options.path);
      const viaRipgrep = await withRipgrep(options, searchRoot, base);
      return viaRipgrep === "missing" ? basic(options, searchRoot, base) : viaRipgrep;
    },
  };
}
