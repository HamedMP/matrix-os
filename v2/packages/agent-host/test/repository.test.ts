import { test, expect } from "vite-plus/test";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Orchestrator } from "../src/orchestration/Orchestrator.ts";
import { inspect, repositoryAction } from "../src/tools/repository.ts";
import { WorkspaceReply, WorkspaceRequest, type GitOperation } from "../src/chat.ts";
import { workspace } from "../src/tools/workspace.ts";
import { checkout } from "./checkout-fixture.ts";

test("confirmed Git writes reject stale revisions and clean up only managed, clean worktrees", async () => {
  const { dir, cwd, run, write, cleanup } = await checkout();
  const host = new Orchestrator(dir, {});
  try {
    const mutate = async (root: string, operation: GitOperation, revision?: string) =>
      WorkspaceReply.parse(
        await repositoryAction(host, root, {
          action: "git",
          operation,
          cwd: root,
          confirmed: true,
          revision: revision ?? (await inspect(host, root)).revision,
        }),
      );
    const initial = await inspect(host, cwd);
    expect(initial.worktrees).toEqual([{ path: cwd, branch: "main" }]);
    for (const name of ["--help", "../escape", "a..b"])
      expect(
        WorkspaceRequest.safeParse({
          action: "git",
          cwd,
          confirmed: true,
          revision: initial.revision,
          operation: { kind: "branch", name },
        }).success,
      ).toBe(false);
    await expect(
      workspace({ action: "git", cwd, revision: initial.revision, operation: { kind: "remove" } }, host),
    ).rejects.toThrow();
    await mutate(cwd, { kind: "branch", name: "feature/test" });
    expect(await run("branch", "--show-current")).toBe("feature/test");
    const before = await inspect(host, cwd);
    await write("tracked", "new");
    await run("add", "tracked");
    const commit = { kind: "commit", message: "test commit" } as const;
    await expect(mutate(cwd, commit, before.revision)).rejects.toThrow("changed");
    await mutate(cwd, commit);
    expect(await run("log", "-1", "--format=%s")).toBe("test commit");
    await expect(mutate(cwd, { kind: "remove" })).rejects.toThrow("Only");
    const created = await mutate(cwd, { kind: "create", name: "second", base: "main" });
    if (created.action !== "git" || !created.checkout) throw new Error("Missing checkout");
    const path = created.checkout.path;
    expect((await inspect(host, path)).managed).toBe(true);
    await writeFile(join(path, "untracked"), "keep");
    await expect(mutate(path, { kind: "remove" })).rejects.toThrow("save changes");
    await rm(join(path, "untracked"));
    await mutate(path, { kind: "remove" });
    expect((await inspect(host, cwd)).worktrees).toHaveLength(1);
    expect(await run("branch", "--list", "second")).toBe("second");
  } finally {
    host.close();
    await cleanup();
  }
});
