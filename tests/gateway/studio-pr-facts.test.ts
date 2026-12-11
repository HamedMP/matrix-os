// The sidebar / Inbox Review shelf's `pr` fact (t14m, ENG-761): an item's folder → its branch → that branch's PR,
// read with the computer's own git and gh. Faults detected: a wrong or stale PR state (a merged PR would wrongly
// auto-settle, an open one would wrongly leave Review), the home repo or a folder outside the home answering,
// a signed-out or missing gh breaking the call instead of reading as "no PR", gh run once per item instead of
// once per repo and branch, and an unbounded cache or request.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { StudioPrFactsResponseSchema } from "@matrix-os/contracts/studio";
import { createStudioPrFacts } from "../../packages/gateway/src/studio-source-control/pr-facts.js";
import { createStudioSourceControlRoutes } from "../../packages/gateway/src/studio-source-control/routes.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-prf-")));
  roots.push(home);
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Owner\n\temail = owner@example.com\n[init]\n\tdefaultBranch = main\n");
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), LC_ALL: "C" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const repo = join(home, "projects", "site", "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "src", "a.ts"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "seed");
  git(repo, "checkout", "-q", "-b", "fix-ci");
  git(repo, "remote", "add", "origin", "git@github.com:o/r.git");
  return { home, repo, git };
}

/** A stand-in `gh` that logs its arguments and answers `gh pr list` with the JSON in `answer` (or fails). */
function fakeGh(home: string, answer: unknown, options: { stderr?: string } = {}) {
  const log = join(home, "gh-args.log");
  const body = join(home, "gh-answer.json");
  writeFileSync(body, JSON.stringify(answer));
  const script = join(home, "fake-gh");
  writeFileSync(script, options.stderr
    ? `#!/bin/sh\necho "$@" >> "${log}"\necho "${options.stderr}" >&2\nexit 1\n`
    : `#!/bin/sh\necho "$@" >> "${log}"\ncat "${body}"\n`, { mode: 0o755 });
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
  return { script, calls, answer: (next: unknown) => writeFileSync(body, JSON.stringify(next)) };
}

const OPEN = { number: 7, title: "Wait for close before reconnecting", url: "https://github.com/o/r/pull/7", state: "OPEN" };
const OLD_CLOSED = { number: 3, title: "First try", url: "https://github.com/o/r/pull/3", state: "CLOSED" };

function ghForMain(s: ReturnType<typeof setup>, rows: typeof OPEN[]) {
  const head = s.git(s.repo, "rev-parse", "HEAD").trim();
  const bind = (values: typeof OPEN[]) => values.map((value) => ({
    ...value, headRefName: "fix-ci", headRefOid: head, headRepository: { name: "r" }, headRepositoryOwner: { login: "o" },
  }));
  const gh = fakeGh(s.home, bind(rows));
  return { ...gh, answer: (values: typeof OPEN[]) => gh.answer(bind(values)) };
}

describe("studio PR facts", () => {
  it("binds a linked worktree's PR to its exact checkout, repository, branch and head", async () => {
    const s = setup();
    const linked = join(s.home, "worktrees", "fix-review");
    mkdirSync(join(s.home, "worktrees"));
    s.git(s.repo, "worktree", "add", "-qb", "fix-review", linked);
    const head = s.git(linked, "rev-parse", "HEAD").trim();
    const row = { ...OPEN, headRefName: "fix-review", headRefOid: head, headRepository: { name: "r" }, headRepositoryOwner: { login: "o" } };
    const gh = fakeGh(s.home, [
      { ...row, number: 31, url: "https://github.com/o/r/pull/31", headRepositoryOwner: { login: "fork" } },
      { ...row, number: 32, url: "https://github.com/o/r/pull/32", headRefOid: "f".repeat(40) },
      row,
    ]);
    const facts = createStudioPrFacts({ homePath: s.home, ghCommand: gh.script });
    const [main, worktree] = await facts.lookup([s.repo, join(linked, "src")]);
    expect(worktree).toMatchObject({
      folder: join(linked, "src"), branch: "fix-review", pr: { number: 7, state: "open" },
      checkout: { root: "worktrees/fix-review", repositoryRoot: "projects/site/repo", head, githubRepository: "o/r" },
    });
    expect(main).toMatchObject({ branch: "fix-ci", pr: null, checkout: { root: "projects/site/repo", repositoryRoot: "projects/site/repo" } });
    expect(gh.calls().find((call) => call.includes("--head=fix-review"))).toContain("--repo github.com/o/r");
  });

  it("gives the folder's branch and its PR, for the repo and a subfolder, with one gh call per repo and branch", async () => {
    const s = setup();
    const gh = ghForMain(s, [OLD_CLOSED, OPEN]);
    const facts = createStudioPrFacts({ homePath: s.home, ghCommand: gh.script });
    const result = await facts.lookup([s.repo, join(s.repo, "src")]);
    const pr = { state: "open", number: 7, title: OPEN.title, url: OPEN.url };
    expect(result).toMatchObject([
      { folder: s.repo, branch: "fix-ci", pr },
      { folder: join(s.repo, "src"), branch: "fix-ci", pr },
    ]);
    expect(gh.calls()).toHaveLength(1);
    // One argument, so a branch can never be read as another gh option (review nit, t22n).
    expect(gh.calls()[0]).toContain("pr list --head=fix-ci --state all");
    await facts.lookup([s.repo]);
    expect(gh.calls()).toHaveLength(1);
  });

  // Items carry home-relative folders (herdr-parity, fid-shell): the renderer never knows the computer's home.
  it("resolves home-relative folders on the computer and answers with the folder as passed", async () => {
    const s = setup();
    const gh = ghForMain(s, [OPEN]);
    const result = await createStudioPrFacts({ homePath: s.home, ghCommand: gh.script }).lookup(["projects/site/repo/src", "", "notes-missing"]);
    expect(result).toMatchObject([
      { folder: "projects/site/repo/src", branch: "fix-ci", pr: { state: "open", number: 7, title: OPEN.title, url: OPEN.url } },
      { folder: "", branch: null, pr: null },
      { folder: "notes-missing", branch: null, pr: null },
    ]);
  });

  it("reads a merged PR as merged, and asks again once the short cache expires", async () => {
    const s = setup();
    let now = 1_000_000;
    const gh = ghForMain(s, [OPEN]);
    const facts = createStudioPrFacts({ homePath: s.home, ghCommand: gh.script, now: () => now });
    expect((await facts.lookup([s.repo]))[0]!.pr?.state).toBe("open");
    gh.answer([{ ...OPEN, state: "MERGED" }]);
    now += 30_000;
    expect((await facts.lookup([s.repo]))[0]!.pr?.state).toBe("open");
    now += 61_000;
    expect((await facts.lookup([s.repo]))[0]!.pr?.state).toBe("merged");
  });

  it("answers null for the home repo, a folder outside the home, a folder with no repo, a missing folder and a detached HEAD", async () => {
    const s = setup();
    s.git(s.home, "init", "-q", "-b", "main");
    const plain = join(s.home, "notes");
    mkdirSync(plain);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "studio-prf-out-")));
    roots.push(outside);
    s.git(outside, "init", "-q", "-b", "main");
    const detached = join(s.home, "projects", "other", "repo");
    mkdirSync(detached, { recursive: true });
    s.git(detached, "init", "-q", "-b", "main");
    writeFileSync(join(detached, "x"), "x\n");
    s.git(detached, "add", "-A");
    s.git(detached, "commit", "-q", "-m", "x");
    s.git(detached, "checkout", "-q", "--detach");
    const gh = fakeGh(s.home, [OPEN]);
    const facts = createStudioPrFacts({ homePath: s.home, ghCommand: gh.script });
    const result = await facts.lookup([s.home, plain, outside, join(s.home, "missing"), detached]);
    expect(result.map((entry) => [entry.branch, entry.pr])).toEqual([[null, null], [null, null], [null, null], [null, null], [null, null]]);
    expect(gh.calls()).toEqual([]);
  });

  // A home inside someone else's repo: a folder in the home resolves to a work tree above it, which never answers.
  it("answers null when the folder's work tree starts above the home", async () => {
    const outer = realpathSync(mkdtempSync(join(tmpdir(), "studio-prf-outer-")));
    roots.push(outer);
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: outer, env: { PATH: process.env.PATH, HOME: outer, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
    const home = join(outer, "home");
    mkdirSync(join(home, "notes"), { recursive: true });
    const gh = fakeGh(home, [OPEN]);
    expect(await createStudioPrFacts({ homePath: home, ghCommand: gh.script }).lookup(["notes", join(home, "notes")])).toEqual([
      { folder: "notes", branch: null, pr: null },
      { folder: join(home, "notes"), branch: null, pr: null },
    ]);
    expect(gh.calls()).toEqual([]);
  });

  it("reads a signed-out gh, a missing gh and a PR link off github.com as no PR", async () => {
    const s = setup();
    const signedOut = fakeGh(s.home, [], { stderr: "To get started with GitHub CLI, please run:  gh auth login" });
    expect(await createStudioPrFacts({ homePath: s.home, ghCommand: signedOut.script }).lookup([s.repo])).toMatchObject([{ folder: s.repo, branch: "fix-ci", pr: null }]);
    expect(await createStudioPrFacts({ homePath: s.home, ghCommand: join(s.home, "no-such-gh") }).lookup([s.repo])).toMatchObject([{ folder: s.repo, branch: "fix-ci", pr: null }]);
    const offSite = ghForMain(s, [{ ...OPEN, url: "https://evil.example/o/r/pull/7" }]);
    expect((await createStudioPrFacts({ homePath: s.home, ghCommand: offSite.script }).lookup([s.repo]))[0]!.pr).toBeNull();
  });

  it("keeps a bounded cache: past its size the oldest repo is asked again", async () => {
    const s = setup();
    const gh = fakeGh(s.home, [OPEN]);
    const other = join(s.home, "projects", "two", "repo");
    mkdirSync(other, { recursive: true });
    s.git(other, "init", "-q", "-b", "main");
    writeFileSync(join(other, "x"), "x\n");
    s.git(other, "add", "-A");
    s.git(other, "commit", "-q", "-m", "x");
    s.git(other, "remote", "add", "origin", "https://github.com/other/repo.git");
    const facts = createStudioPrFacts({ homePath: s.home, ghCommand: gh.script, maxEntries: 1 });
    await facts.lookup([s.repo]);
    await facts.lookup([other]);
    await facts.lookup([s.repo]);
    expect(gh.calls()).toHaveLength(3);
  });
});

describe("studio PR facts route", () => {
  function app(options: { flag?: boolean; principal?: unknown; owner?: boolean; home: string; gh: string }) {
    const routes = createStudioSourceControlRoutes({
      principal: () => (options.principal === undefined ? { userId: "owner-1" } : options.principal) as never,
      isOwner: () => options.owner ?? true,
      flagOn: async () => options.flag ?? true,
      resolveProject: async () => { throw new Error("unused"); },
      sourceControl: {} as never,
      listPullRequests: async () => [],
      prFacts: createStudioPrFacts({ homePath: options.home, ghCommand: options.gh }),
    });
    const hono = new Hono();
    hono.route("/", routes);
    return hono;
  }
  const post = (hono: Hono, body: unknown) => hono.request("/api/studio/source-control/pr-facts", {
    method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
  });

  it("gates on flag, sign-in and owner, and answers no-store facts that match the contract", async () => {
    const s = setup();
    const gh = ghForMain(s, [OPEN]).script;
    expect((await post(app({ home: s.home, gh, flag: false }), { folders: [s.repo] })).status).toBe(503);
    expect((await post(app({ home: s.home, gh, principal: null }), { folders: [s.repo] })).status).toBe(401);
    expect((await post(app({ home: s.home, gh, owner: false }), { folders: [s.repo] })).status).toBe(403);
    const ok = await post(app({ home: s.home, gh }), { folders: [s.repo] });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
    const body = StudioPrFactsResponseSchema.parse(await ok.json());
    expect(body.facts[0]).toMatchObject({ folder: s.repo, branch: "fix-ci", pr: { state: "open", number: 7 } });
  });

  it("refuses a folder escaping the home, more than 64 folders and an oversized body", async () => {
    const s = setup();
    const hono = app({ home: s.home, gh: fakeGh(s.home, []).script });
    expect((await post(hono, { folders: ["../outside"] })).status).toBe(400);
    expect((await post(hono, { folders: ["projects/../../outside"] })).status).toBe(400);
    expect((await post(hono, { folders: ["projects/site/repo"] })).status).toBe(200);
    expect((await post(hono, { folders: Array.from({ length: 65 }, (_, i) => `/x/${i}`) })).status).toBe(400);
    expect((await post(hono, { folders: ["/" + "a".repeat(200 * 1024)] })).status).toBe(413);
  });
});
