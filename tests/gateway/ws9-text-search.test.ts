import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { Hono } from "hono";
import { FilesTextSearchResultSchema } from "@matrix-os/contracts";
import { createTextSearch } from "../../packages/gateway/src/files/text-search.js";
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
});
