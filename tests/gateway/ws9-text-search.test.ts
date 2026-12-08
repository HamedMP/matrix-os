import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { Hono } from "hono";
import { FilesTextSearchResultSchema } from "@matrix-os/contracts";
import { TextSearchPathError, createTextSearch, utf16Offset } from "../../packages/gateway/src/files/text-search.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";

const hasRipgrep = (() => {
  try {
    execFileSync("rg", ["--version"], { stdio: "ignore" });
    return true;
  } catch (error: unknown) {
    console.warn("ripgrep is not installed; its tests are skipped:", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
})();

describe("WS-9 B6 project text search", () => {
  let homePath: string;

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-text-"));
    mkdirSync(join(homePath, "projects/site/src"), { recursive: true });
    writeFileSync(join(homePath, "projects/site/src/app.ts"), "const --flag = 1;\nexport function render() {}\nrenderAll();\n");
    writeFileSync(join(homePath, "projects/site/README.md"), "# Site\nrender the page\n");
    mkdirSync(join(homePath, "data/browser-profiles"), { recursive: true });
    writeFileSync(join(homePath, "data/browser-profiles/cookies.txt"), "render secret\n");
  });

  afterEach(() => rmSync(homePath, { recursive: true, force: true }));

  const base = { path: "", caseSensitive: false, wholeWord: false, regex: false };

  it.runIf(hasRipgrep)("finds matches grouped by file with highlight ranges, and never reads denied paths", async () => {
    const result = await createTextSearch(homePath).search({ ...base, q: "render" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.engine).toBe("ripgrep");
    expect(result.files.map((file) => file.path).sort()).toEqual(["projects/site/README.md", "projects/site/src/app.ts"]);
    const app = result.files.find((file) => file.path.endsWith("app.ts"))!;
    expect(app.matches.map((match) => match.line)).toEqual([2, 3]);
    expect(app.matches[0]!.ranges).toEqual([[16, 22]]);
  });

  it.runIf(hasRipgrep)("whole word and case sensitivity narrow the results", async () => {
    const word = await createTextSearch(homePath).search({ ...base, q: "render", wholeWord: true });
    expect(word.status === "ok" ? word.total : -1).toBe(2);
    const cased = await createTextSearch(homePath).search({ ...base, q: "Render", caseSensitive: true });
    expect(cased.status === "ok" ? cased.total : -1).toBe(0);
  });

  it.runIf(hasRipgrep)("searches a pattern that starts with -- literally instead of running it as a flag", async () => {
    const result = await createTextSearch(homePath).search({ ...base, q: "--flag" });
    expect(result.status === "ok" ? result.files.map((file) => file.path) : []).toEqual(["projects/site/src/app.ts"]);
  });

  it.runIf(hasRipgrep)("runs a catastrophic regex against a 1 MB line within the deadline", async () => {
    writeFileSync(join(homePath, "projects/site/big.txt"), `${"a".repeat(1_000_000)}b\n`);
    const started = Date.now();
    const result = await createTextSearch(homePath).search({ ...base, q: "(a+)+$", regex: true });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(result.status).toBe("ok");
  });

  it.runIf(hasRipgrep)("stops at 2,000 matches and says so", async () => {
    writeFileSync(join(homePath, "projects/site/many.txt"), "hit\n".repeat(2_001));
    const result = await createTextSearch(homePath).search({ ...base, q: "hit" });
    expect(result.status === "ok" ? [result.total, result.truncated] : null).toEqual([2_000, true]);
  });

  it("falls back to a literal search without ripgrep and refuses a regex there", async () => {
    const search = createTextSearch(homePath, { rgPath: "/nonexistent/rg" });
    const literal = await search.search({ ...base, q: "render" });
    expect(literal.status === "ok" ? [literal.engine, literal.files.length] : null).toEqual(["basic", 2]);
    expect(await search.search({ ...base, q: "a+", regex: true })).toEqual({ status: "unavailable", reason: "regex_needs_ripgrep" });
  });

  it("serves GET /api/files/text-search behind the flag and validates input", async () => {
    const app = new Hono();
    registerWs9Routes(app, { homePath, env: { MATRIX_FLAGS: "all" } });
    const response = await app.request("/api/files/text-search?q=render&path=projects/site");
    expect(response.status).toBe(200);
    expect(FilesTextSearchResultSchema.parse(await response.json()).status).toBe("ok");
    expect((await app.request("/api/files/text-search?q=")).status).toBe(400);
    expect((await app.request("/api/files/text-search?q=x&path=../etc")).status).toBe(400);
    const off = new Hono();
    registerWs9Routes(off, { homePath, env: { MATRIX_FLAGS: "studio_v2" } });
    expect((await off.request("/api/files/text-search?q=render")).status).toBe(503);
  });

  it("refuses a search root that is a symlink leaving the home, with either engine", async () => {
    const outside = mkdtempSync(join(tmpdir(), "ws9-outside-"));
    writeFileSync(join(outside, "secret.txt"), "render outside\n");
    symlinkSync(outside, join(homePath, "projects/escape"));
    try {
      await expect(createTextSearch(homePath).search({ ...base, path: "projects/escape", q: "render" })).rejects.toBeInstanceOf(TextSearchPathError);
      await expect(createTextSearch(homePath, { rgPath: "/nonexistent/rg" }).search({ ...base, path: "projects/escape", q: "render" })).rejects.toBeInstanceOf(TextSearchPathError);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("converts ripgrep's UTF-8 byte offsets to string offsets", () => {
    const line = "café — render";
    const byteStart = Buffer.byteLength("café — ", "utf8");
    expect(utf16Offset(line, byteStart)).toBe("café — ".length);
    expect(line.slice(utf16Offset(line, byteStart), utf16Offset(line, byteStart + 6))).toBe("render");
  });

  it.runIf(hasRipgrep)("highlights the right characters after non-ASCII text", async () => {
    writeFileSync(join(homePath, "projects/site/notes.md"), "café — render\n");
    const result = await createTextSearch(homePath).search({ ...base, path: "projects/site", q: "render" });
    if (result.status !== "ok") throw new Error("search failed");
    const match = result.files.find((file) => file.path === "projects/site/notes.md")!.matches[0]!;
    expect(match.text.slice(...match.ranges[0]!)).toBe("render");
  });

  it("stops the fallback walk at the deadline even inside one large folder", async () => {
    mkdirSync(join(homePath, "big"));
    for (let index = 0; index < 50; index += 1) writeFileSync(join(homePath, "big", `f${index}.txt`), "render\n");
    let clock = 0;
    // Each clock read moves time 1 s on: the 3 s deadline passes inside the folder, before its 50 files are read.
    const result = await createTextSearch(homePath, { rgPath: "/nonexistent/rg", now: () => (clock += 1000) }).search({ ...base, path: "big", q: "render" });
    if (result.status !== "ok") throw new Error("search failed");
    expect(result.timedOut).toBe(true);
    expect(result.total).toBeLessThan(5);
  });

  it.runIf(hasRipgrep)("reports an invalid regular expression as a failed search, not zero results", async () => {
    const result = await createTextSearch(homePath).search({ ...base, q: "a(", regex: true });
    expect(result).toEqual({ status: "unavailable", reason: "search_failed" });
  });
});
