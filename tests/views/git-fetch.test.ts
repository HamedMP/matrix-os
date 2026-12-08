import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  fetchGitViewSource, gitCloneArgs, GitFetchError, parseGitSource, resolveLocalViewSource,
} from "../../packages/gateway/src/views/git-fetch";

const dirs: string[] = [];
async function temp(prefix: string) { const dir = await mkdtemp(join(tmpdir(), prefix)); dirs.push(dir); return dir; }
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

/** A stand-in `git`: `clone` runs `body` with the destination; `rev-parse` prints a commit. */
async function fakeGit(body: string) {
  const dir = await temp("fake-git-");
  const record = join(dir, "record.json");
  const script = join(dir, "git");
  await writeFile(script, `#!/usr/bin/env node
const fs = require("node:fs"); const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("rev-parse")) { process.stdout.write("0123456789abcdef0123456789abcdef01234567\\n"); process.exit(0); }
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args, env: process.env }));
const dest = args[args.length - 1];
fs.mkdirSync(dest, { recursive: true });
${body}
`);
  await chmod(script, 0o755);
  return { gitPath: script, record: async () => JSON.parse(await readFile(record, "utf8")) as { args: string[]; env: Record<string, string> } };
}
const tempRootContents = async (root: string) => (await readdir(root)).filter((name) => name.startsWith("matrix-view-src-"));

describe("view Git sources (B5, spec 2773 security)", () => {
  // Fault: an SSRF or local-file source gets cloned.
  it("accepts only https URLs on the four allowlisted hosts", () => {
    expect(parseGitSource({ git: "https://github.com/acme/agents-first" })).toEqual({ url: "https://github.com/acme/agents-first", ref: null });
    expect(parseGitSource({ git: "https://codeberg.org/acme/v.git", ref: "v1.2.0" })).toEqual({ url: "https://codeberg.org/acme/v.git", ref: "v1.2.0" });
    for (const git of [
      "http://github.com/a/b", "https://github.com.evil.io/a/b", "https://evil.io/github.com/a/b", "https://user:pw@github.com/a/b",
      "https://github.com:8443/a/b", "file:///home/matrix/repo", "ssh://github.com/a/b", "https://169.254.169.254/a/b",
      "https://github.com/a/b?x=1", "https://github.com/../etc/passwd", "https://github.com/a",
    ]) expect(parseGitSource({ git }), git).toBeNull();
    expect(parseGitSource({ git: "https://github.com/a/b", ref: "--upload-pack=x" })).toBeNull();
    expect(parseGitSource({ git: "https://github.com/a/b", ref: "a/../b" })).toBeNull();
  });

  it("clones shallow with hooks, redirects, submodules and other protocols off, in an empty environment", async () => {
    const git = await fakeGit(`fs.writeFileSync(path.join(dest, "matrix.json"), "{}");`);
    process.env.ANTHROPIC_API_KEY = "sk-ant-should-not-leak";
    try {
      const result = await fetchGitViewSource({ git: "https://github.com/acme/agents-first", ref: "main" }, { gitPath: git.gitPath });
      expect(result.sha).toBe("0123456789abcdef0123456789abcdef01234567");
      expect(existsSync(join(result.dir, "matrix.json"))).toBe(true);
      const { args, env } = await git.record();
      for (const flag of ["core.hooksPath=/dev/null", "core.symlinks=false", "http.followRedirects=false", "protocol.allow=never", "protocol.https.allow=always"]) expect(args).toContain(flag);
      expect(args).toEqual(expect.arrayContaining(["--depth", "1", "--no-recurse-submodules", "--branch", "main", "--", "https://github.com/acme/agents-first"]));
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(env.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      await result.cleanup();
      expect(existsSync(result.dir)).toBe(false);
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
    }
  });

  it("kills a clone over the size limit and removes what it wrote", async () => {
    const root = await temp("git-root-");
    const git = await fakeGit(`fs.writeFileSync(path.join(dest, "big.bin"), Buffer.alloc(3 * 1024 * 1024)); setTimeout(() => {}, 5000);`);
    await expect(fetchGitViewSource({ git: "https://github.com/a/b" }, { gitPath: git.gitPath, maxBytes: 1024 * 1024, tempRoot: root }))
      .rejects.toMatchObject({ code: "too_large" });
    expect(await tempRootContents(root)).toEqual([]);
  });

  // Fault: git's children outlive the kill and keep writing.
  it("kills the whole process group at the time limit", async () => {
    const root = await temp("git-root-");
    const marker = join(root, "child-alive");
    const childCode = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"), 1500)`;
    const git = await fakeGit(`require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(childCode)}], { stdio: "ignore" }); setTimeout(() => {}, 10000);`);
    await expect(fetchGitViewSource({ git: "https://github.com/a/b" }, { gitPath: git.gitPath, timeoutMs: 300, tempRoot: root }))
      .rejects.toMatchObject({ code: "timeout" });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(existsSync(marker)).toBe(false);
  });

  it("kills a clone at the time limit", async () => {
    const root = await temp("git-root-");
    const git = await fakeGit(`setTimeout(() => {}, 10000);`);
    await expect(fetchGitViewSource({ git: "https://github.com/a/b" }, { gitPath: git.gitPath, timeoutMs: 300, tempRoot: root }))
      .rejects.toMatchObject({ code: "timeout" });
    expect(await tempRootContents(root)).toEqual([]);
  });

  it("refuses a refused source before running git", async () => {
    await expect(fetchGitViewSource({ git: "https://example.com/a/b" }, { gitPath: "/nonexistent" })).rejects.toMatchObject({ code: "refused" });
    // A git that cannot start fails (and settles) rather than hanging.
    await expect(fetchGitViewSource({ git: "https://github.com/a/b" }, { gitPath: "/nonexistent" })).rejects.toMatchObject({ code: "failed" });
  });

  // The real git honours the protocol rule: even if a file:// URL got through, git refuses it.
  it("makes real git refuse a non-https transport", async () => {
    const dir = await temp("git-real-");
    const bare = join(dir, "bare.git");
    expect(spawnSync("git", ["init", "--bare", "-q", bare]).status).toBe(0);
    const result = spawnSync("git", gitCloneArgs(`file://${bare}`, null, join(dir, "out")), { env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    expect(result.status).not.toBe(0);
    expect(String(result.stderr)).toMatch(/transport 'file' not allowed/);
  });

  it("takes a local source only from a real directory inside ~/apps", async () => {
    const home = await temp("view-home-");
    await mkdir(join(home, "apps", "agents-first"), { recursive: true });
    const outside = await temp("outside-");
    await symlink(outside, join(home, "apps", "linked"));
    await expect(resolveLocalViewSource(home, "agents-first")).resolves.toMatch(/apps\/agents-first$/);
    await expect(resolveLocalViewSource(home, "linked")).rejects.toMatchObject({ code: "refused" });
    await expect(resolveLocalViewSource(home, "../etc")).rejects.toMatchObject({ code: "refused" });
    await expect(resolveLocalViewSource(home, "missing")).rejects.toMatchObject({ code: "refused" });
  });
});
