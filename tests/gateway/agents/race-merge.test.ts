import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPatch, findOverlaps, parseUnifiedDiff } from "../../../packages/gateway/src/agents/race/merge-hunks.js";
import { defaultRaceGit } from "../../../packages/gateway/src/agents/race/service.js";

const DIFF_A = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,3 @@
 line1
-line2
+line2 from A
 line3
@@ -8,3 +8,4 @@
 line8
 line9
+line9b from A
 line10
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const a = 1;
+export const b = 2;
`;
const DIFF_B = `diff --git a/src/app.ts b/src/app.ts
index 1111111..4444444 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -2,3 +2,3 @@
 line2
-line3
+line3 from B
 line4
@@ -14,3 +14,3 @@
 line14
-line15
+line15 from B
 line16
`;

// Fault detected (spec 2782 RAC-5/RAC-7): racers' hunks misread, overlapping picks merged
// silently, or a merged patch that does not apply where the hunks came from.
describe("race merge: hunks, overlaps, patch", () => {
  it("parses files and hunks with stable ids, counts and new-file headers", () => {
    const files = parseUnifiedDiff(DIFF_A);
    expect(files.map((file) => [file.path, file.hunks.length])).toEqual([["src/app.ts", 2], ["src/new.ts", 1]]);
    expect(files[0]!.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, additions: 1, deletions: 1 });
    expect(files[1]!.header).toContain("--- /dev/null");
    expect(parseUnifiedDiff(DIFF_A)[0]!.hunks[1]!.id).toBe(files[0]!.hunks[1]!.id);
    expect(files[0]!.hunks[0]!.id).not.toBe(files[0]!.hunks[1]!.id);
  });

  it("finds overlapping picks in the same file, and none for disjoint ones", () => {
    const a = parseUnifiedDiff(DIFF_A)[0]!;
    const b = parseUnifiedDiff(DIFF_B)[0]!;
    const pick = (entryId: string, file: typeof a, index: number) => ({ entryId, path: file.path, header: file.header, hunk: file.hunks[index]! });
    expect(findOverlaps([pick("A", a, 0), pick("B", b, 0)])).toEqual([{ path: "src/app.ts", hunks: [{ entryId: "A", hunkId: a.hunks[0]!.id }, { entryId: "B", hunkId: b.hunks[0]!.id }] }]);
    expect(findOverlaps([pick("A", a, 1), pick("B", b, 1), pick("A", a, 0)])).toEqual([]);
  });

  it("builds one patch with new-side starts shifted by earlier hunks", () => {
    const a = parseUnifiedDiff(DIFF_A)[0]!;
    const b = parseUnifiedDiff(DIFF_B)[0]!;
    const patch = buildPatch([
      { entryId: "B", path: b.path, header: b.header, hunk: b.hunks[1]! },
      { entryId: "A", path: a.path, header: a.header, hunk: a.hunks[1]! },
    ]);
    expect(patch).toContain("@@ -8,3 +8,4 @@");
    expect(patch).toContain("@@ -14,3 +15,3 @@");
    expect(patch.indexOf("@@ -8,3")).toBeLessThan(patch.indexOf("@@ -14,3"));
  });
});

describe("race merge on a real repository", () => {
  let dir: string;
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env }).toString();
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ws4-race-merge-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("applies disjoint hunks from two racers onto the base and commits; an overlap does not apply", async () => {
    const repo = join(dir, "repo");
    execFileSync("mkdir", ["-p", repo]);
    git(repo, "init", "-q");
    await writeFile(join(repo, "app.txt"), Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join("\n") + "\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    const base = (await defaultRaceGit.headCommit(repo))!;
    for (const name of ["a", "b"]) git(repo, "worktree", "add", "-q", join(dir, name), base);
    const edit = async (name: string, from: string, to: string) => {
      const path = join(dir, name, "app.txt");
      await writeFile(path, (await readFile(path, "utf8")).replace(from, to));
    };
    await edit("a", "line2\n", "line2 from A\n");
    await edit("b", "line15\n", "line15 from B\n");
    const a = parseUnifiedDiff((await defaultRaceGit.diff!(join(dir, "a"), base))!)[0]!;
    const b = parseUnifiedDiff((await defaultRaceGit.diff!(join(dir, "b"), base))!)[0]!;
    git(repo, "worktree", "add", "-q", "-b", "race/abc123/merged", join(dir, "merged"), base);
    const patch = buildPatch([{ entryId: "a", path: a.path, header: a.header, hunk: a.hunks[0]! }, { entryId: "b", path: b.path, header: b.header, hunk: b.hunks[0]! }]);
    const applied = await defaultRaceGit.applyAndCommit!(join(dir, "merged"), patch, "Merge race abc123");
    expect(applied).toMatchObject({ ok: true });
    const merged = await readFile(join(dir, "merged", "app.txt"), "utf8");
    expect(merged).toContain("line2 from A");
    expect(merged).toContain("line15 from B");
    expect(git(join(dir, "merged"), "log", "--format=%s", "-1").trim()).toBe("Merge race abc123");

    await edit("b", "line2\n", "line2 from B\n");
    const b2 = parseUnifiedDiff((await defaultRaceGit.diff!(join(dir, "b"), base))!)[0]!;
    git(repo, "worktree", "add", "-q", "-b", "race/abc123/merged-2", join(dir, "merged2"), base);
    const clash = buildPatch([{ entryId: "a", path: a.path, header: a.header, hunk: a.hunks[0]! }, { entryId: "b", path: b2.path, header: b2.header, hunk: b2.hunks[0]! }]);
    expect(await defaultRaceGit.applyAndCommit!(join(dir, "merged2"), clash, "Merge race abc123")).toEqual({ ok: false });
    expect(git(join(dir, "merged2"), "status", "--porcelain").trim()).toBe("");
  });
});

describe("races.diff and races.merge (service, real git)", () => {
  let dir: string;
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env }).toString();
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ws4-race-merge-svc-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("lists hunks per file per racer, merges disjoint picks into race/<id6>/merged, and blocks overlaps", async () => {
    const { createAgentsTestDb, OWNER } = await import("./support.js");
    const { createAgentOrchestrationServices } = await import("../../../packages/gateway/src/agents/services.js");
    const { MergeRaceResultSchema, RaceDiffSchema } = await import("@matrix-os/contracts/agents-orchestration");
    const fixture = await createAgentsTestDb();
    const repo = join(dir, "repo");
    execFileSync("mkdir", ["-p", repo]);
    git(repo, "init", "-q");
    await writeFile(join(repo, "app.txt"), Array.from({ length: 20 }, (_, i) => `line${i + 1}`).join("\n") + "\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    const base = git(repo, "rev-parse", "HEAD").trim();
    for (const name of ["a", "b"]) git(repo, "worktree", "add", "-q", join(dir, name), base);
    const edit = async (name: string, from: string, to: string) => {
      const path = join(dir, name, "app.txt");
      await writeFile(path, (await readFile(path, "utf8")).replace(from, to));
    };
    await edit("a", "line2\n", "line2 from A\n");
    await edit("b", "line15\n", "line15 from B\n");
    await edit("b", "line3\n", "line3 from B\n");
    const created: string[] = [];
    const mergeStarted = Promise.withResolvers<void>();
    const resumeMerge = Promise.withResolvers<void>();
    const services = await createAgentOrchestrationServices({
      db: fixture.db, ownerId: OWNER, computerId: "main", homePath: dir, watchdogAutostart: false,
      now: () => new Date("2026-12-08T10:00:00Z"),
      worktrees: {
        async create(input) {
          mergeStarted.resolve();
          await resumeMerge.promise;
          const path = join(dir, `wt-${created.length}`);
          git(repo, "worktree", "add", "-q", "-b", input.branch, path, input.baseRef ?? base);
          created.push(input.branch);
          return { ok: true, id: `wt${created.length}`, path };
        },
        async remove() { return true; },
      },
    });
    try {
      const raceId = "00000000-0000-4000-8000-0000000007a1";
      const entryA = "00000000-0000-4000-8000-0000000007aa";
      const entryB = "00000000-0000-4000-8000-0000000007bb";
      await fixture.db.insertInto("agent_races").values({ id: raceId, owner_id: OWNER, client_request_id: "race-merge-1", project_id: "app", task: "t", base_ref: "main", base_commit: base, test_command: null, state: "finished", winner_entry_id: null, revision: 1, created_at: new Date(), finished_at: null }).execute();
      for (const [id, position, path] of [[entryA, 0, join(dir, "a")], [entryB, 1, join(dir, "b")]] as const) {
        await fixture.db.insertInto("agent_race_entries").values({
          id, race_id: raceId, position, harness: position === 0 ? "claude" : "codex", model: null, computer_id: null, branch: `race/000000/${position}`,
          worktree_id: `w${position}`, worktree_path: path, node_id: null, workspace_id: null, tab_id: null, state: "done", failure: null,
          started_at: null, finished_at: null, cost_usd: null, tokens: null, tests_passed: null, tests_total: null, files_changed: null, additions: null, deletions: null,
        }).execute();
      }
      const diff = RaceDiffSchema.parse(await services.races.diff(OWNER, raceId));
      expect(diff.unavailableEntryIds).toEqual([]);
      expect(diff.files.map((f) => f.path)).toEqual(["app.txt"]);
      const hunks = Object.fromEntries(diff.files[0]!.entries.map((e) => [e.entryId, e.hunks]));
      expect(hunks[entryA]).toHaveLength(1);
      expect(hunks[entryB]!.length).toBeGreaterThanOrEqual(2);

      const overlapB = hunks[entryB]!.find((h) => h.oldStart <= 3)!;
      const clash = MergeRaceResultSchema.parse(await services.races.merge(OWNER, raceId, { hunks: [{ entryId: entryA, hunkId: hunks[entryA]![0]!.id }, { entryId: entryB, hunkId: overlapB.id }] }));
      expect(clash.state).toBe("conflict");
      expect(created).toEqual([]);

      const farB = hunks[entryB]!.find((h) => h.oldStart > 10)!;
      const merging = services.races.merge(OWNER, raceId, { hunks: [{ entryId: entryA, hunkId: hunks[entryA]![0]!.id }, { entryId: entryB, hunkId: farB.id }] });
      // Another tab picks while the merged checkout is being prepared. The merge
      // can finish, but its revision must not revoke the already-issued Undo.
      await Promise.race([mergeStarted.promise, merging]);
      const picked = await services.races.pick(OWNER, raceId, { entryId: entryA, baseRevision: 1, confirmNoTests: true });
      resumeMerge.resolve();
      const merged = MergeRaceResultSchema.parse(await merging);
      expect(merged).toMatchObject({ state: "merged", branch: "race/000000/merged" });
      const content = git(repo, "show", "race/000000/merged:app.txt");
      expect(content).toContain("line2 from A");
      expect(content).toContain("line15 from B");
      expect(content).not.toContain("line3 from B");
      expect((await services.races.get(OWNER, raceId)).mergedBranch).toBe("race/000000/merged");
      await expect(services.races.unpick(OWNER, raceId, picked.revision)).resolves.toMatchObject({
        state: "finished", winnerEntryId: null, mergedBranch: "race/000000/merged",
      });
      await expect(services.races.merge(OWNER, raceId, { hunks: [{ entryId: entryA, hunkId: "0".repeat(16) }] })).rejects.toMatchObject({ code: "conflict" });
    } finally {
      resumeMerge.resolve();
      await services.close();
      await fixture.close();
    }
  });
});
