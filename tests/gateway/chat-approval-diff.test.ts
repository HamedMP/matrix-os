import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatExecutionRootResolver } from "../../packages/gateway/src/chat/execution-root.js";
import { registerWs5ChatRoutes } from "../../packages/gateway/src/chat/ws5-chat-routes.js";
import type { ApprovalDiffOptions } from "../../packages/gateway/src/chat/approval-diff-routes.js";
import { markVerifiedLocalOwner, type PrincipalSource } from "../../packages/gateway/src/request-principal.js";

const owner = { type: "personal" as const, ownerId: "user_preview_owner" };
const refs = { chatId: "chat_preview", runId: "run_preview", approvalId: "approval_preview" };
const url = `/api/chats/${refs.chatId}/runs/${refs.runId}/approvals/${refs.approvalId}/diff`;
const worktreeId = "wt_abc123def456";
const rootPaths: string[] = [];
afterEach(async () => Promise.all(rootPaths.splice(0).map(path => rm(path, { recursive: true, force: true }))));

async function fixture(runtimeOwnerId = owner.ownerId, fileName = "settings.ts") {
  const homePath = await realpath(await mkdtemp(join(tmpdir(), "matrix-approval-diff-")));
  rootPaths.push(homePath);
  const main = join(homePath, "projects", "preview");
  const worktree = join(homePath, "worktrees", "preview", worktreeId);
  await Promise.all([mkdir(main, { recursive: true }), mkdir(dirname(worktree), { recursive: true })]);
  const gitIn = (cwd: string, ...args: string[]) => execFileSync("git", args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: homePath, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    stdio: "ignore",
  });
  const git = (...args: string[]) => gitIn(main, ...args);
  git("init", "-q", "-b", "main");
  await writeFile(join(main, fileName), "export const value = 'original';\n");
  git("--literal-pathspecs", "add", "--", fileName);
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Initial test file");
  git("worktree", "add", "-qb", "preview", "--", worktree);
  await Promise.all([
    writeFile(join(main, fileName), "export const value = 'main checkout';\n"),
    writeFile(join(worktree, fileName), "export const value = 'approved checkout';\n"),
  ]);
  let worktreeCreatedAt = "2026-12-10T00:00:00.000Z";
  const roots = createChatExecutionRootResolver({
    homePath,
    projects: { getProjectById: async () => ({ ok: true, project: { id: "proj_preview", slug: "preview", localPath: main } }),
      resolveProjectWorkingDirectory: async () => main },
    worktrees: { getWorktree: async () => ({ ok: true, worktree: { id: worktreeId, projectSlug: "preview", path: worktree, createdAt: worktreeCreatedAt } }) },
  });
  const { ref, fingerprint } = await roots.resolve({ ...owner, ownerId: runtimeOwnerId }, { kind: "worktree", projectId: "proj_preview", worktreeId });
  const target = vi.fn<ApprovalDiffOptions["readTarget"]>(async () => ({ filePath: join(worktree, fileName), provenance: { ref, fingerprint } }));
  const bind = (requestOwnerId = runtimeOwnerId, source: PrincipalSource = "jwt", verifiedLocal = false) => {
    const app = new Hono();
    if (verifiedLocal) app.use("*", async (context, next) => { markVerifiedLocalOwner(context, requestOwnerId); await next(); });
    registerWs5ChatRoutes({ app, chatRepository: null, orchestrator: null,
      getPrincipal: () => ({ source, userId: requestOwnerId }), env: { MATRIX_FLAGS: "studio_v2,studio_v2_chat" },
      approvalDiff: { homePath, ownerId: runtimeOwnerId, roots, readTarget: target },
    });
    return app;
  };
  return {
    bind, target, replaceWorktree: () => { worktreeCreatedAt = "2026-12-11T00:00:00.000Z"; },
    afterNextRootValidation(callback: () => void) {
      const revalidate = roots.revalidate.bind(roots);
      vi.spyOn(roots, "revalidate").mockImplementationOnce(async (...args) => {
        const root = await revalidate(...args);
        callback();
        return root;
      });
    },
    writeWorktree: (content: string) => writeFile(join(worktree, fileName), content),
    async redirectWorktreeGitDir() {
      const unrelated = join(homePath, "unrelated");
      await mkdir(unrelated);
      gitIn(unrelated, "init", "-q");
      await writeFile(join(unrelated, fileName), "export const value = 'unrelated checkout';\n");
      gitIn(unrelated, "--literal-pathspecs", "add", "--", fileName);
      gitIn(unrelated, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Unrelated repository");
      await writeFile(join(worktree, ".git"), `gitdir: ${join(unrelated, ".git")}\n`);
    },
  };
}

describe("scoped Chat approval working-tree diff", () => {
  it("reads the pending worktree file and refuses the stale fingerprint instead of reading the main checkout", async () => {
    const x = await fixture();
    const app = x.bind();
    const response = await app.request(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toMatch(/no-store/);
    const diff: { path: string; hunks: Array<{ lines: Array<{ text: string }> }> } = await response.json();
    expect(diff.path).toBe("settings.ts");
    expect(diff.hunks.flatMap(hunk => hunk.lines.map(line => line.text)).join("\n"))
      .toContain("approved checkout");
    expect(JSON.stringify(diff)).not.toContain("main checkout");
    expect(x.target).toHaveBeenCalledWith(owner, refs);
    x.replaceWorktree();
    expect((await app.request(url)).status).toBe(404);
  });

  it("refuses a different owner before resolving the pending file", async () => {
    const x = await fixture();
    expect((await x.bind("user_other").request(url)).status).toBe(403);
    expect(x.target).not.toHaveBeenCalled();
  });

  it("only accepts local ownership established by the private runtime authentication path", async () => {
    const localOwner = "local-01dcf1d2-e75c-431e-8dfa-cf1fb0814787";
    const x = await fixture(localOwner);
    expect((await x.bind(localOwner, "local-owner").request(url)).status).toBe(403);
    expect((await x.bind(localOwner, "api-token").request(url)).status).toBe(403);
    expect(x.target).not.toHaveBeenCalled();
    expect((await x.bind(localOwner, "local-owner", true).request(url)).status).toBe(200);
    expect(x.target).toHaveBeenCalledWith({ type: "personal", ownerId: localOwner }, refs);
  });

  it("drops the diff if approval settles before the response", async () => {
    const x = await fixture();
    const target = (await x.target(owner, refs))!;
    x.target.mockClear().mockResolvedValueOnce(target).mockResolvedValueOnce(null);
    const response = await x.bind().request(url);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Diff not available" });
  });

  it("keeps brackets literal in a project file name", async () => {
    const x = await fixture(owner.ownerId, "[slug].ts");
    const response = await x.bind().request(url);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ path: "[slug].ts" });
  });

  it("refuses an ambiguous parent component in the native tool path", async () => {
    const x = await fixture();
    const target = (await x.target(owner, refs))!;
    x.target.mockResolvedValue({ ...target, filePath: `${dirname(target.filePath)}/ambiguous/../settings.ts` });
    const response = await x.bind().request(url);
    expect(response.status).toBe(404);
  });

  it.each(["/", "/."])("refuses the directory-form target suffix %s", async suffix => {
    const x = await fixture();
    const target = (await x.target(owner, refs))!;
    x.target.mockResolvedValue({ ...target, filePath: target.filePath + suffix });
    expect((await x.bind().request(url)).status).toBe(404);
  });

  it("omits the preview when Stop has already cancelled the Run", async () => {
    const x = await fixture();
    const target = (await x.target(owner, refs))!;
    const aborted = { ...target, runSignal: AbortSignal.abort() };
    x.target.mockResolvedValue(aborted);
    const response = await x.bind().request(url);
    expect(response.status).toBe(404);
  });

  it("omits the preview when Stop cancels it after the first checkout validation", async () => {
    const x = await fixture();
    const target = (await x.target(owner, refs))!;
    const run = new AbortController();
    const active = { ...target, runSignal: run.signal };
    x.target.mockResolvedValue(active);
    x.afterNextRootValidation(() => run.abort());
    const response = await x.bind().request(url);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Diff not available" });
  });

  it("refuses an unrelated Git directory even if the linked worktree path remains registered", async () => {
    const x = await fixture();
    await x.redirectWorktreeGitDir();
    const response = await x.bind().request(url);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Diff not available" });
  });

  it("makes an oversized preview unavailable without sending a large response to the host", async () => {
    const x = await fixture();
    await x.writeWorktree(`${"a".repeat(1_500)}\n`.repeat(400));
    const response = await x.bind().request(url);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Diff not available" });
  });
});
