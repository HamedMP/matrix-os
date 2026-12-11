import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioSourceControlDiffSchema } from "@matrix-os/contracts/studio";
import { createStudioSourceControl, SourceControlError } from "../../packages/gateway/src/studio-source-control/git-repo.js";
import { createStudioSourceControlRoutes, createProjectResolver } from "../../packages/gateway/src/studio-source-control/routes.js";
import * as gitRunner from "../../packages/gateway/src/studio-source-control/run-bounded.js";

const OWNER = { type: "user" as const, id: "owner-1" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function gitEnv(home: string) {
  return { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), LC_ALL: "C" };
}

/** A Matrix home with an identity, one registered project `demo` (its own repo) and a bare remote. */
function setup(options: { identity?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "studio-sc-")));
  roots.push(home);
  if (options.identity !== false) writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Owner\n\temail = owner@example.com\n[init]\n\tdefaultBranch = main\n");
  else writeFileSync(join(home, ".gitconfig"), "[init]\n\tdefaultBranch = main\n");
  const env = gitEnv(home);
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" });
  // A managed (scratch/GitHub) project's work tree is `projects/<slug>/repo`, as the registry requires.
  const project = join(home, "projects", "demo", "repo");
  mkdirSync(project, { recursive: true });
  const record = join(home, "system", "projects", "demo");
  mkdirSync(record, { recursive: true });
  writeFileSync(join(record, "config.json"), JSON.stringify({
    id: "proj_demo", name: "demo", slug: "demo", kind: "scratch", localPath: project,
    addedAt: "2026-12-10T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z", ownerScope: OWNER,
  }));
  return { home, project, git, env };
}

function seedRepo(s: ReturnType<typeof setup>, objectFormat: "sha1" | "sha256" = "sha1") {
  s.git(s.project, "init", "-q", "-b", "main", `--object-format=${objectFormat}`);
  writeFileSync(join(s.project, "a.ts"), "one\ntwo\nthree\n");
  writeFileSync(join(s.project, "gone.ts"), "bye\n");
  s.git(s.project, "add", "-A");
  // A repo without an owner identity still needs a first commit for these tests.
  s.git(s.project, "-c", "user.name=Seed", "-c", "user.email=seed@example.com", "commit", "-q", "-m", "seed");
}

function withRemote(s: ReturnType<typeof setup>) {
  const remote = join(s.home, "remote.git");
  s.git(s.home, "init", "-q", "--bare", "-b", "main", remote);
  s.git(s.project, "remote", "add", "origin", remote);
  s.git(s.project, "push", "-q", "-u", "origin", "main");
  return remote;
}

const sc = (s: ReturnType<typeof setup>) => createStudioSourceControl({ homePath: s.home });

describe("studio source control: status", () => {
  // Fault: Changes lists the wrong letters or counts, or misses deleted/untracked files.
  it("reports branch, modified, untracked and deleted files with line counts", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), "one\n2\nthree\nfour\n");
    writeFileSync(join(s.project, "new.ts"), "x\ny\n");
    rmSync(join(s.project, "gone.ts"));
    const status = await sc(s).status(s.project);
    expect(status).toMatchObject({ branch: "main", base: null, ahead: 0, behind: 0, truncated: false, hasRemote: false });
    expect(status.files).toEqual([
      { path: "a.ts", status: "M", additions: 2, deletions: 1 },
      { path: "gone.ts", status: "D", additions: 0, deletions: 1 },
      { path: "new.ts", status: "U", additions: 2, deletions: 0 },
    ]);
  });

  // Fault: ahead/behind and the compared branch are invented instead of read from the upstream.
  it("reads the upstream and how far ahead the branch is", async () => {
    const s = setup(); seedRepo(s); withRemote(s);
    writeFileSync(join(s.project, "a.ts"), "changed\n");
    s.git(s.project, "commit", "-q", "-am", "local");
    const status = await sc(s).status(s.project);
    expect(status).toMatchObject({ branch: "main", base: "origin/main", ahead: 1, behind: 0, hasRemote: true, files: [] });
  });

  // Fault: a brand-new repo (no commits yet) errors instead of listing its files.
  it("works in a repo with no commits", async () => {
    const s = setup(); s.git(s.project, "init", "-q", "-b", "main");
    writeFileSync(join(s.project, "first.ts"), "a\n");
    const status = await sc(s).status(s.project);
    expect(status.branch).toBe("main");
    expect(status.files).toEqual([{ path: "first.ts", status: "U", additions: 1, deletions: 0 }]);
  });

  // Fault (QA home is itself a repo): a project folder without its own repo shows the enclosing repo's changes.
  // Fault (QA 02:27 incident): a project folder without its own .git makes git act on the owner's HOME repo.
  // Every operation, reads and writes alike, must refuse, and the home repo must gain no commit or staged file.
  it("refuses a project folder that is not its own repository, for every operation", async () => {
    const s = setup(); s.git(s.home, "init", "-q", "-b", "main");
    writeFileSync(join(s.home, "secret.token"), "do-not-commit\n");
    writeFileSync(join(s.project, "a.ts"), "x\n");
    const ops = sc(s);
    await expect(ops.status(s.project)).rejects.toMatchObject({ code: "not_a_repository" });
    await expect(ops.diff(s.project, "a.ts")).rejects.toMatchObject({ code: "not_a_repository" });
    await expect(ops.commit(s.project, "Should never land")).rejects.toMatchObject({ code: "not_a_repository" });
    await expect(ops.push(s.project)).rejects.toMatchObject({ code: "not_a_repository" });
    await expect(ops.pull(s.project)).rejects.toMatchObject({ code: "not_a_repository" });
    expect(() => s.git(s.home, "rev-parse", "-q", "--verify", "HEAD")).toThrow();
    expect(s.git(s.home, "diff", "--cached", "--name-only").trim()).toBe("");
  });
});

describe("studio source control: diff", () => {
  // Fault: diff lines carry wrong numbers, so line comments land on the wrong line.
  it("returns hunks with old and new line numbers for a tracked file", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), "one\n2\nthree\n");
    const diff = await sc(s).diff(s.project, "a.ts");
    expect(diff.truncated).toBe(false);
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]!.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "one" },
      { kind: "del", oldLine: 2, newLine: null, text: "two" },
      { kind: "add", oldLine: null, newLine: 2, text: "2" },
      { kind: "context", oldLine: 3, newLine: 3, text: "three" },
    ]);
  });

  it("shows an untracked file as all added lines", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "new.ts"), "x\ny\n");
    const diff = await sc(s).diff(s.project, "new.ts");
    expect(diff.hunks[0]!.lines.map((line) => [line.kind, line.newLine, line.text])).toEqual([["add", 1, "x"], ["add", 2, "y"]]);
  });

  it("previews raw bytes without invoking Git clean or process filters", async () => {
    const s = setup(); seedRepo(s);
    s.git(s.project, "gc", "--prune=now");
    s.git(s.project, "config", "filter.preview.clean", "false");
    s.git(s.project, "config", "filter.preview.process", "false");
    s.git(s.project, "config", "filter.preview.required", "true");
    writeFileSync(join(s.project, ".gitattributes"), "*.ts filter=preview\n");
    writeFileSync(join(s.project, "a.ts"), "one\n2\nthree\n");
    const runBounded = gitRunner.runBounded;
    const run = vi.spyOn(gitRunner, "runBounded").mockImplementation((command, args, cwd, env, limits) => {
      // Stop any regression before launching a Git command that can run filters.
      expect(args).not.toContain("status");
      expect(args).not.toContain("diff");
      expect(args.find((arg) => !arg.startsWith("--"))).toBe("cat-file");
      return runBounded(command, args, cwd, env, limits);
    });
    try {
      const preview = StudioSourceControlDiffSchema.parse(await sc(s).diff(s.project, "a.ts", { readOnlyPreview: true }));
      expect(preview.hunks.flatMap((hunk) => hunk.lines).filter((line) => line.kind !== "context")).toEqual([
        { kind: "del", oldLine: 2, newLine: null, text: "two" },
        { kind: "add", oldLine: null, newLine: 2, text: "2" },
      ]);
      expect(run).toHaveBeenCalled();
      for (const [, args, cwd, env] of run.mock.calls) {
        expect(args).toContain(`--git-dir=${cwd}`);
        expect(cwd).not.toBe(s.project);
        expect(env).toMatchObject({ GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
        expect(() => realpathSync(cwd)).toThrow();
      }
    } finally {
      run.mockRestore();
    }
  });

  it("previews literal added and deleted paths and refuses symlink traversal", async () => {
    const s = setup(); seedRepo(s);
    s.git(s.project, "pack-refs", "--all");
    const preview = (path: string) => sc(s).diff(s.project, path, { readOnlyPreview: true });
    writeFileSync(join(s.project, "[new].ts"), "first\n");
    rmSync(join(s.project, "gone.ts"));
    symlinkSync(s.home, join(s.project, "outside"), "dir");
    await expect(preview("[new].ts")).resolves.toMatchObject({ hunks: [{ lines: [{ kind: "add", newLine: 1, text: "first" }] }] });
    await expect(preview("gone.ts")).resolves.toMatchObject({ hunks: [{ lines: [{ kind: "del", oldLine: 1, text: "bye" }] }] });
    await expect(preview("outside/.gitconfig")).rejects.toMatchObject({ code: "unavailable" });
  });

  it("refuses a missing blob without using the partial clone remote", async () => {
    const s = setup(); seedRepo(s);
    s.git(s.project, "config", "remote.origin.promisor", "true");
    const blob = s.git(s.project, "rev-parse", "HEAD:a.ts").trim();
    rmSync(join(s.project, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
    writeFileSync(join(s.project, "a.ts"), "changed\n");
    await expect(sc(s).diff(s.project, "a.ts", { readOnlyPreview: true })).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each(["sha1", "sha256"] as const)("uses a private Git object store for a packed %s baseline", async (format) => {
    const s = setup(); seedRepo(s, format);
    const path = "nested/[a].ts";
    mkdirSync(join(s.project, "nested"));
    writeFileSync(join(s.project, path), "baseline\n");
    s.git(s.project, "add", "--", path);
    s.git(s.project, "commit", "-qm", "nested file");
    s.git(s.project, "gc", "--prune=now");
    writeFileSync(join(s.project, path), "edited\n");
    const objects = join(s.project, ".git", "objects");
    let replaced = false;
    const runBounded = gitRunner.runBounded;
    const run = vi.spyOn(gitRunner, "runBounded").mockImplementation((command, args, cwd, env, limits) => {
      // Check the actual subprocess boundary before executing Git.
      expect(args).toContain(`--git-dir=${cwd}`);
      expect(env.GIT_OBJECT_DIRECTORY ?? join(cwd, "objects")).toBe(join(cwd, "objects"));
      if (!replaced) {
        expect(readdirSync(join(cwd, "objects"))).toEqual(["pack"]);
        const pack = join(cwd, "objects", "pack");
        const names = readdirSync(pack);
        expect(names.map((name) => name.split(".").at(-1)).sort()).toEqual(["idx", "pack"]);
        for (const name of names) {
          expect(readlinkSync(join(pack, name))).toMatch(new RegExp(`^/proc/${process.pid}/fd/\\d+$`));
        }
        renameSync(join(objects, "pack"), join(s.project, "previous-pack"));
        mkdirSync(join(objects, "pack"));
        writeFileSync(join(objects, "info", "alternates"), "missing-alternate\n");
        replaced = true;
      }
      return runBounded(command, args, cwd, env, limits);
    });
    try {
      await expect(sc(s).diff(s.project, path, { readOnlyPreview: true })).resolves.toMatchObject({
        path,
        hunks: [{ lines: [
          { kind: "del", oldLine: 1, newLine: null, text: "baseline" },
          { kind: "add", oldLine: null, newLine: 1, text: "edited" },
        ] }],
      });
      expect(replaced).toBe(true);
    } finally {
      run.mockRestore();
    }
  });

  it.each(["loose object", "loose directory", "pack", "pack index"])("refuses a symlinked %s before starting Git", async (type) => {
    const s = setup(); seedRepo(s);
    const objects = join(s.project, ".git", "objects");
    let candidate: string;
    if (type.startsWith("loose")) {
      const head = s.git(s.project, "rev-parse", "HEAD").trim();
      const directory = join(objects, head.slice(0, 2));
      candidate = type === "loose directory" ? directory : join(directory, head.slice(2));
    } else {
      s.git(s.project, "gc", "--prune=now");
      const pack = join(objects, "pack");
      const suffix = type === "pack" ? ".pack" : ".idx";
      candidate = join(pack, readdirSync(pack).find((name) => name.endsWith(suffix))!);
    }
    renameSync(candidate, join(s.project, "original-object"));
    symlinkSync(join(s.project, "missing-object"), candidate);
    writeFileSync(join(s.project, "a.ts"), "edited\n");
    const run = vi.spyOn(gitRunner, "runBounded");
    try {
      await expect(sc(s).diff(s.project, "a.ts", { readOnlyPreview: true })).rejects.toMatchObject({ code: "unavailable" });
      expect(run).not.toHaveBeenCalled();
    } finally {
      run.mockRestore();
    }
  });

  it("uses a packed blob reached through a loose commit and trees", async () => {
    const s = setup(); seedRepo(s);
    s.git(s.project, "gc", "--prune=now");
    const path = "nested/[copy].ts";
    mkdirSync(join(s.project, "nested"));
    writeFileSync(join(s.project, path), readFileSync(join(s.project, "gone.ts")));
    s.git(s.project, "add", "--", path);
    s.git(s.project, "commit", "-qm", "reference packed content");
    writeFileSync(join(s.project, path), "changed\n");
    const run = vi.spyOn(gitRunner, "runBounded");
    try {
      await expect(sc(s).diff(s.project, path, { readOnlyPreview: true })).resolves.toMatchObject({
        path,
        hunks: [{ lines: [
          { kind: "del", oldLine: 1, newLine: null, text: "bye" },
          { kind: "add", oldLine: null, newLine: 1, text: "changed" },
        ] }],
      });
      expect(run.mock.calls.map(([, args]) => args.at(-2))).toEqual(["-s", "blob"]);
    } finally {
      run.mockRestore();
    }
  });

  it("bounds a raw preview and honors a cancelled request before launching Git", async () => {
    const s = setup(); seedRepo(s);
    const sourceControl = sc(s);
    const signal = AbortSignal.abort(new Error("preview cancelled"));
    const run = vi.spyOn(gitRunner, "runBounded");
    try {
      await expect(sourceControl.diff(s.project, "a.ts", { readOnlyPreview: true, signal })).rejects.toBe(signal.reason);
      expect(run).not.toHaveBeenCalled();
    } finally {
      run.mockRestore();
    }
    writeFileSync(join(s.project, "a.ts"), "changed\n".repeat(401));
    await expect(sourceControl.diff(s.project, "a.ts", { readOnlyPreview: true })).resolves.toEqual({
      path: "a.ts", hunks: [], truncated: true,
    });
  });

  it("reports an oversized working file as too_large before reading Git objects", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), Buffer.alloc(600 * 1024, 97));
    const run = vi.spyOn(gitRunner, "runBounded");
    try {
      await expect(sc(s).diff(s.project, "a.ts", { readOnlyPreview: true })).rejects.toMatchObject({ code: "too_large" });
      expect(run).not.toHaveBeenCalled();
    } finally {
      run.mockRestore();
    }
  });

  it("accepts a registered linked worktree and refuses redirected gitdir or commondir", async () => {
    const s = setup(); seedRepo(s);
    const other = setup(); seedRepo(other);
    const checkout = join(s.home, "linked");
    s.git(s.project, "worktree", "add", "-q", "--detach", checkout);
    s.git(other.project, "worktree", "add", "-q", "--detach", join(other.home, "linked"));
    const dotGit = join(checkout, ".git");
    const original = readFileSync(dotGit, "utf8");
    const common = join(s.project, ".git", "worktrees", "linked", "commondir");
    writeFileSync(join(checkout, "a.ts"), "linked edit\n");
    const preview = () => sc(s).diff(checkout, "a.ts", { readOnlyPreview: true, repositoryRoot: s.project });
    await expect(preview()).resolves.toMatchObject({ path: "a.ts", truncated: false });
    writeFileSync(dotGit, readFileSync(join(other.home, "linked", ".git")));
    await expect(preview()).rejects.toMatchObject({ code: "not_a_repository" });
    writeFileSync(dotGit, original);
    writeFileSync(common, join(other.project, ".git") + "\n");
    await expect(preview()).rejects.toMatchObject({ code: "not_a_repository" });
  });

  it("discards a preview when the checkout is replaced during an object read", async () => {
    const s = setup(); seedRepo(s);
    s.git(s.project, "gc", "--prune=now");
    writeFileSync(join(s.project, "a.ts"), "changed\n");
    let replaced = false;
    const runBounded = gitRunner.runBounded;
    const run = vi.spyOn(gitRunner, "runBounded").mockImplementation((command, args, cwd, env, limits) => {
      if (args.includes("cat-file") && !replaced) {
        renameSync(s.project, join(s.home, "moved-checkout"));
        mkdirSync(s.project);
        replaced = true;
      }
      return runBounded(command, args, cwd, env, limits);
    });
    try {
      await expect(sc(s).diff(s.project, "a.ts", { readOnlyPreview: true })).rejects.toMatchObject({ code: "not_a_repository" });
    } finally {
      run.mockRestore();
    }
  });

  // Fault: the diff route reads any path it is given (outside the repo, or an unchanged file).
  it("only diffs paths the status lists", async () => {
    const s = setup(); seedRepo(s);
    await expect(sc(s).diff(s.project, "a.ts")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(sc(s).diff(s.project, "../../.gitconfig")).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("studio source control: commit", () => {
  // Fault: committing "these 2 files" also commits everything else that was changed or staged.
  it("commits only the chosen paths, including a new file", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), "changed\n");
    writeFileSync(join(s.project, "new.ts"), "x\n");
    writeFileSync(join(s.project, "keep.ts"), "later\n");
    const { commitId } = await sc(s).commit(s.project, "Add new and change a", ["a.ts", "new.ts"]);
    expect(commitId).toMatch(/^[0-9a-f]{40}$/);
    expect(s.git(s.project, "show", "--name-only", "--format=%s|%an", "HEAD").trim().split("\n")).toEqual(["Add new and change a|Owner", "", "a.ts", "new.ts"]);
    expect((await sc(s).status(s.project)).files.map((file) => file.path)).toEqual(["keep.ts"]);
  });

  it("commits every change when no paths are given, deletions included", async () => {
    const s = setup(); seedRepo(s);
    rmSync(join(s.project, "gone.ts"));
    writeFileSync(join(s.project, "new.ts"), "x\n");
    await sc(s).commit(s.project, "All");
    expect((await sc(s).status(s.project)).files).toEqual([]);
  });

  it("refuses paths that are not changed, an empty commit, and a missing identity", async () => {
    const s = setup(); seedRepo(s);
    await expect(sc(s).commit(s.project, "Nothing")).rejects.toMatchObject({ code: "nothing_to_commit" });
    writeFileSync(join(s.project, "a.ts"), "changed\n");
    await expect(sc(s).commit(s.project, "Sneak", ["gone.ts"])).rejects.toMatchObject({ code: "invalid_request" });
    const bare = setup({ identity: false }); seedRepo(bare);
    writeFileSync(join(bare.project, "a.ts"), "changed\n");
    await expect(sc(bare).commit(bare.project, "No identity")).rejects.toMatchObject({ code: "identity_missing" });
  });
});

describe("studio source control: push and pull", () => {
  it("pushes the branch and pulls fast-forward changes", async () => {
    const s = setup(); seedRepo(s); const remote = withRemote(s);
    writeFileSync(join(s.project, "a.ts"), "local\n");
    s.git(s.project, "commit", "-q", "-am", "local");
    await sc(s).push(s.project);
    expect((await sc(s).status(s.project)).ahead).toBe(0);
    const other = join(s.home, "other");
    s.git(s.home, "clone", "-q", remote, other);
    writeFileSync(join(other, "b.ts"), "from elsewhere\n");
    s.git(other, "add", "-A"); s.git(other, "commit", "-q", "-m", "elsewhere"); s.git(other, "push", "-q");
    await sc(s).pull(s.project);
    expect(s.git(s.project, "log", "-1", "--format=%s").trim()).toBe("elsewhere");
  });

  it("names the failure: no remote, a rejected push, a pull that cannot fast-forward", async () => {
    const s = setup(); seedRepo(s);
    await expect(sc(s).push(s.project)).rejects.toMatchObject({ code: "no_remote" });
    await expect(sc(s).pull(s.project)).rejects.toMatchObject({ code: "no_remote" });
    const remote = withRemote(s);
    const other = join(s.home, "other");
    s.git(s.home, "clone", "-q", remote, other);
    writeFileSync(join(other, "b.ts"), "theirs\n"); s.git(other, "add", "-A"); s.git(other, "commit", "-q", "-m", "theirs"); s.git(other, "push", "-q");
    writeFileSync(join(s.project, "a.ts"), "mine\n"); s.git(s.project, "commit", "-q", "-am", "mine");
    await expect(sc(s).push(s.project)).rejects.toMatchObject({ code: "push_rejected" });
    await expect(sc(s).pull(s.project)).rejects.toMatchObject({ code: "pull_conflict" });
  });
});

describe("source control routes", () => {
  const owner = { userId: "owner-1", source: "configured" } as never;
  function app(s: ReturnType<typeof setup>, options: { principal?: unknown; flag?: boolean } = {}) {
    return createStudioSourceControlRoutes({
      principal: () => (options.principal === undefined ? owner : options.principal) as never,
      isOwner: (principal) => (principal as { userId: string }).userId === "owner-1",
      flagOn: async () => options.flag ?? true,
      resolveProject: createProjectResolver({ homePath: s.home }),
      sourceControl: sc(s),
      listPullRequests: async () => [],
    });
  }
  const q = (project: string) => `?project=${encodeURIComponent(project)}`;

  // Fault: a non-owner, a signed-out caller or a flag-off gateway reaches the owner's git.
  it("gates on flag, sign-in and owner", async () => {
    const s = setup(); seedRepo(s);
    expect((await app(s, { flag: false }).request(`/api/studio/source-control/status${q(s.project)}`)).status).toBe(503);
    expect((await app(s, { principal: null }).request(`/api/studio/source-control/status${q(s.project)}`)).status).toBe(401);
    expect((await app(s, { principal: { userId: "someone" } }).request(`/api/studio/source-control/status${q(s.project)}`)).status).toBe(403);
  });

  // Fault: any folder path (the home, another user's checkout) is accepted as a project.
  it("serves only registered projects and answers no-store", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), "x\n");
    const ok = await app(s).request(`/api/studio/source-control/status${q(s.project)}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await ok.json()).files).toEqual([{ path: "a.ts", status: "M", additions: 1, deletions: 3 }]);
    expect((await app(s).request(`/api/studio/source-control/status${q(s.home)}`)).status).toBe(404);
    expect((await app(s).request(`/api/studio/source-control/status?project=relative`)).status).toBe(400);
  });

  // Fault (studio-next asks per slug): a slug-addressed client can't reach a project, or one request names two projects.
  it("also takes a project slug, but never a slug and a path together", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), "x\n");
    const bySlug = await app(s).request("/api/studio/source-control/status?slug=demo");
    expect(bySlug.status).toBe(200);
    expect((await bySlug.json()).files).toHaveLength(1);
    expect((await app(s).request("/api/studio/source-control/status?slug=missing")).status).toBe(404);
    expect((await app(s).request("/api/studio/source-control/status?slug=..%2Fetc")).status).toBe(400);
    expect((await app(s).request(`/api/studio/source-control/status${q(s.project)}&slug=demo`)).status).toBe(400);
    const commit = await app(s).request("/api/studio/source-control/commit", { method: "POST", body: JSON.stringify({ slug: "demo", message: "By slug" }), headers: { "content-type": "application/json" } });
    expect(commit.status).toBe(200);
  });

  it("commits, diffs, bounds the body and maps errors without details", async () => {
    const s = setup(); seedRepo(s);
    writeFileSync(join(s.project, "a.ts"), "x\n");
    const diff = await app(s).request(`/api/studio/source-control/diff${q(s.project)}&path=a.ts`);
    expect(diff.status).toBe(200);
    const post = (path: string, body: string) => app(s).request(`/api/studio/source-control/${path}`, { method: "POST", body, headers: { "content-type": "application/json" } });
    const commit = await post("commit", JSON.stringify({ project: s.project, message: "Change a" }));
    expect(commit.status).toBe(200);
    expect((await commit.json()).commitId).toMatch(/^[0-9a-f]{40}$/);
    const empty = await post("commit", JSON.stringify({ project: s.project, message: "Again" }));
    expect(empty.status).toBe(409);
    expect(await empty.json()).toEqual({ error: "nothing_to_commit" });
    expect((await post("push", JSON.stringify({ project: s.project }))).status).toBe(409);
    expect((await post("commit", "{")).status).toBe(400);
    expect((await post("commit", JSON.stringify({ project: s.project, message: "x".repeat(40_000) }))).status).toBe(413);
  });
});

it("SourceControlError carries only a code", () => {
  expect(new SourceControlError("busy").code).toBe("busy");
});

/** A stand-in `gh`: records its arguments, then answers like `gh pr create` (or fails with the given stderr). */
function fakeGh(s: ReturnType<typeof setup>, options: { stderr?: string } = {}) {
  const log = join(s.home, "gh-args.log");
  const script = join(s.home, "fake-gh");
  writeFileSync(script, options.stderr
    ? `#!/bin/sh\necho "$@" >> "${log}"\necho "${options.stderr}" >&2\nexit 1\n`
    : `#!/bin/sh\necho "$@" >> "${log}"\necho "https://github.com/o/r/pull/7"\n`, { mode: 0o755 });
  return { script, log };
}

describe("studio source control: pull requests", () => {
  // Fault: "Create draft PR" opens a PR for an unpushed branch (gh would prompt), or not as a draft, or on the wrong repo.
  it("pushes a new branch, then opens a draft PR on the project's GitHub repo", async () => {
    const s = setup(); seedRepo(s); withRemote(s);
    s.git(s.project, "checkout", "-q", "-b", "fix-ci");
    writeFileSync(join(s.project, "a.ts"), "fixed\n");
    s.git(s.project, "commit", "-q", "-am", "Fix reconnect");
    const gh = fakeGh(s);
    const pr = await createStudioSourceControl({ homePath: s.home, ghCommand: gh.script }).createPullRequest(s.project, { owner: "o", repo: "r" });
    expect(pr).toEqual({ number: 7, title: "Fix reconnect", url: "https://github.com/o/r/pull/7", draft: true });
    expect(execFileSync("cat", [gh.log], { encoding: "utf8" }).trim()).toBe("pr create --repo o/r --head fix-ci --draft --fill");
    expect(s.git(s.project, "rev-parse", "--abbrev-ref", "fix-ci@{upstream}").trim()).toBe("origin/fix-ci");
  });

  it("names the failure: no remote, already open, GitHub not signed in or gh missing", async () => {
    const s = setup(); seedRepo(s);
    await expect(createStudioSourceControl({ homePath: s.home, ghCommand: fakeGh(s).script }).createPullRequest(s.project, { owner: "o", repo: "r" })).rejects.toMatchObject({ code: "no_remote" });
    withRemote(s);
    s.git(s.project, "checkout", "-q", "-b", "fix-ci");
    const exists = fakeGh(s, { stderr: "a pull request for branch fix-ci into branch main already exists" });
    await expect(createStudioSourceControl({ homePath: s.home, ghCommand: exists.script }).createPullRequest(s.project, { owner: "o", repo: "r" })).rejects.toMatchObject({ code: "pull_request_exists" });
    const auth = fakeGh(s, { stderr: "To get started with GitHub CLI, please run:  gh auth login" });
    await expect(createStudioSourceControl({ homePath: s.home, ghCommand: auth.script }).createPullRequest(s.project, { owner: "o", repo: "r" })).rejects.toMatchObject({ code: "github_unavailable" });
    await expect(createStudioSourceControl({ homePath: s.home, ghCommand: join(s.home, "no-such-gh") }).createPullRequest(s.project, { owner: "o", repo: "r" })).rejects.toMatchObject({ code: "github_unavailable" });
  });

  // Fault (QA 02:27 lesson): a PR is opened from the owner's home repo when the project folder has no .git.
  it("refuses outside the project's own repo", async () => {
    const s = setup(); s.git(s.home, "init", "-q", "-b", "main");
    await expect(createStudioSourceControl({ homePath: s.home, ghCommand: fakeGh(s).script }).createPullRequest(s.project, { owner: "o", repo: "r" })).rejects.toMatchObject({ code: "not_a_repository" });
  });
});

describe("pull request routes", () => {
  const owner = { userId: "owner-1", source: "configured" } as never;
  function prApp(s: ReturnType<typeof setup>, options: { github?: boolean; prs?: Array<{ number: number; title: string; headRef: string }> } = {}) {
    const resolve = createProjectResolver({ homePath: s.home });
    return createStudioSourceControlRoutes({
      principal: () => owner,
      isOwner: () => true,
      flagOn: async () => true,
      resolveProject: async (ref, principal) => {
        const found = await resolve(ref, principal);
        return options.github ? { ...found, project: { ...found.project, github: { owner: "o", repo: "r", htmlUrl: "https://github.com/o/r" } } } : found;
      },
      sourceControl: createStudioSourceControl({ homePath: s.home, ghCommand: fakeGh(s).script }),
      listPullRequests: async () => (options.prs ?? []).map((pr) => ({ ...pr, author: null, baseRef: "main", state: "OPEN" })),
    });
  }

  // Fault: the PR row shows a made-up PR, another branch's PR, or a link that isn't the PR's GitHub page.
  it("finds the open PR for the current branch and links it on GitHub", async () => {
    const s = setup(); seedRepo(s); withRemote(s);
    s.git(s.project, "checkout", "-q", "-b", "fix-ci");
    const res = await prApp(s, { github: true, prs: [{ number: 3, title: "Other", headRef: "other" }, { number: 9, title: "Fix CI", headRef: "fix-ci" }] })
      .request("/api/studio/source-control/pull-request?slug=demo");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pullRequest: { number: 9, title: "Fix CI", url: "https://github.com/o/r/pull/9" }, canOpen: true });
  });

  it("says a PR can't be opened for a project that isn't on GitHub", async () => {
    const s = setup(); seedRepo(s); withRemote(s);
    expect(await (await prApp(s).request("/api/studio/source-control/pull-request?slug=demo")).json()).toEqual({ pullRequest: null, canOpen: false });
    const create = await prApp(s).request("/api/studio/source-control/pull-request", { method: "POST", body: JSON.stringify({ slug: "demo" }), headers: { "content-type": "application/json" } });
    expect(create.status).toBe(409);
    expect(await create.json()).toEqual({ error: "github_unavailable" });
  });

  it("opens a draft PR for a GitHub project", async () => {
    const s = setup(); seedRepo(s); withRemote(s);
    s.git(s.project, "checkout", "-q", "-b", "fix-ci");
    const create = await prApp(s, { github: true }).request("/api/studio/source-control/pull-request", { method: "POST", body: JSON.stringify({ slug: "demo" }), headers: { "content-type": "application/json" } });
    expect(create.status).toBe(200);
    expect((await create.json()).pullRequest).toMatchObject({ number: 7, url: "https://github.com/o/r/pull/7", draft: true });
  });
});
