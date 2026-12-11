import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as contracts from "@matrix-os/contracts";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import { PinnedDirectory } from "../../packages/gateway/src/app-gallery/pinned-directory.js";
import * as gitRunner from "../../packages/gateway/src/studio-source-control/run-bounded.js";
import { createProjectManager } from "../../packages/gateway/src/project-manager.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";
import { createGatewayFolderBrowser } from "../../packages/client/src/studio/folder-browser-gateway.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const OWNER = "user_folder_test";
const MACHINE = "machine_folder_test";
const SLOT = "laptop";
const COMPUTER = "computer:laptop";
const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("MATRIX_MACHINE_ID", MACHINE);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", SLOT);
  const home = realpathSync(mkdtempSync(join(tmpdir(), "matrix-folder-browser-")));
  roots.push(home);
  let actor = OWNER;
  const app = new Hono();
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, actor);
    await next();
  });
  registerFileRoutes(app, { homePath: home });
  const list = (query: Record<string, string> = {}, target = { ownerId: OWNER, machineId: MACHINE, runtimeSlot: SLOT }) => app.request(
    `/api/files/list?${new URLSearchParams({ view: "folders", computerId: COMPUTER, path: "", ...query })}`,
    { headers: { [contracts.CHAT_EXPECTED_TARGET_HEADER]: contracts.encodeChatExpectedTargetHeader(target) } },
  );
  return { app, home, list, as: (id: string) => { actor = id; } };
}

describe("Matrix folder browser's mounted Files route", () => {
  it("binds the owner, physical machine and slot before listing", async () => {
    const f = fixture();
    mkdirSync(join(f.home, "allowed"));
    expect(await (await f.list()).json()).toEqual({
      status: "ok", computerId: COMPUTER, path: "", entries: [{ name: "allowed", isDir: true, isGitRepo: false }], truncated: false,
    });
    expect(await (await f.list({}, { ownerId: OWNER, machineId: "replacement", runtimeSlot: SLOT })).json())
      .toEqual({ status: "error", code: "target_changed" });
    expect(await (await f.list({}, { ownerId: OWNER, machineId: MACHINE, runtimeSlot: "primary" })).json())
      .toEqual({ status: "error", code: "target_changed" });
    expect(await (await f.app.request(`/api/files/list?view=folders&computerId=${encodeURIComponent(COMPUTER)}`)).json())
      .toEqual({ status: "error", code: "invalid_request" });
    f.as("user_other");
    expect(await (await f.list()).json()).toEqual({ status: "error", code: "forbidden" });
  });

  it("refuses a contradictory computer label with a verified target before listing", async () => {
    const f = fixture();
    const entries = vi.spyOn(PinnedDirectory.prototype, "entries");
    const response = await f.list({ computerId: "computer:primary" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ status: "error", code: "target_changed" });
    expect(entries).not.toHaveBeenCalled();
  });

  it("lists only permitted directories and identifies an exact Git root with its branch", async () => {
    const f = fixture();
    for (const name of ["repo", "plain", ".notes", ".ssh", "system"]) mkdirSync(join(f.home, name));
    writeFileSync(join(f.home, "document.txt"), "file content");
    symlinkSync(join(f.home, "repo"), join(f.home, "alias"), "dir");
    execFileSync("git", ["init", "-qb", "fixture-branch"], { cwd: join(f.home, "repo") });
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-q", "--allow-empty", "-m", "seed"], { cwd: join(f.home, "repo") });
    execFileSync("git", ["worktree", "add", "-qb", "other-branch", join(f.home, "linked")], { cwd: join(f.home, "repo") });
    mkdirSync(join(f.home, "repo", "ordinary-child"));
    const git = vi.spyOn(gitRunner, "runBounded");
    const result = await (await f.list({ includeHidden: "true" })).json();
    expect(result).toEqual({ status: "ok", computerId: COMPUTER, path: "", truncated: false, entries: [
      { name: ".notes", isDir: true, isGitRepo: false },
      { name: "linked", isDir: true, isGitRepo: true, branch: "other-branch" },
      { name: "plain", isDir: true, isGitRepo: false },
      { name: "repo", isDir: true, isGitRepo: true, branch: "fixture-branch" },
    ] });
    expect(await (await f.list({ path: "repo" })).json()).toMatchObject({
      entries: [{ name: "ordinary-child", isDir: true, isGitRepo: false }],
    });
    expect(git).not.toHaveBeenCalled();
    for (const [path, code] of [["alias", "invalid_path"], ["../outside", "invalid_path"], [".ssh", "permission_denied"],
      ["missing", "not_found"], ["document.txt", "not_directory"]]) {
      expect(await (await f.list({ path })).json()).toEqual({ status: "error", code });
    }
  });

  it("maps denied directory reads without returning the filesystem diagnostic", async () => {
    const f = fixture();
    vi.spyOn(PinnedDirectory.prototype, "entries").mockRejectedValueOnce(Object.assign(new Error("synthetic private path"), { code: "EACCES" }));
    expect(await (await f.list()).json()).toEqual({ status: "error", code: "permission_denied" });
  });

  it("discards entries if the browsed directory was replaced while enumerating it", async () => {
    const f = fixture();
    mkdirSync(join(f.home, "browse", "old"), { recursive: true });
    const entries = PinnedDirectory.prototype.entries;
    vi.spyOn(PinnedDirectory.prototype, "entries").mockImplementationOnce(async function (this: PinnedDirectory) {
      const handle = await entries.call(this);
      renameSync(join(f.home, "browse"), join(f.home, "retired"));
      mkdirSync(join(f.home, "browse", "new"), { recursive: true });
      return handle;
    });
    expect(await (await f.list({ path: "browse" })).json()).toEqual({ status: "error", code: "target_changed" });
    expect(await (await f.list({ path: "browse" })).json()).toMatchObject({ entries: [{ name: "new" }] });
  });

  it("caps a page and binds its cursor to the same folder and hidden setting", async () => {
    const f = fixture();
    const parent = join(f.home, "browse");
    mkdirSync(parent);
    for (let index = 0; index < 501; index += 1) mkdirSync(join(parent, `folder-${String(index).padStart(3, "0")}`));
    const first = await (await f.list({ path: "browse" })).json();
    expect(first.entries).toHaveLength(500);
    expect(first).toMatchObject({ truncated: true, nextCursor: expect.any(String) });
    expect(await (await f.list({ path: "browse", cursor: first.nextCursor, includeHidden: "true" })).json())
      .toEqual({ status: "error", code: "invalid_cursor" });
    expect(await (await f.list({ path: "", cursor: first.nextCursor })).json())
      .toEqual({ status: "error", code: "invalid_cursor" });
    expect(await (await f.list({ path: "browse", cursor: first.nextCursor })).json())
      .toEqual({ status: "ok", computerId: COMPUTER, path: "browse", entries: [{ name: "folder-500", isDir: true, isGitRepo: false }], truncated: false });
  });

  it("uses the bound client across mounted list, guarded mkdir, open and exact catalog readback", async () => {
    const f = fixture();
    mkdirSync(join(f.home, "repo"));
    const engine = await createTestPGlite();
    const db = new Kysely({ dialect: engine.dialect });
    try {
      const ownerScope = { type: "user", id: OWNER } as const;
      const projects = createProjectManager({ homePath: f.home, runtimeSlot: SLOT, ownerDatabase: () => db });
      f.app.route("/", createWorkspaceRoutes({ homePath: f.home, projectManager: projects, folderRuntimeOwnerId: OWNER }));
      const target = { computerId: COMPUTER, ownerId: OWNER, machineId: MACHINE, runtimeSlot: SLOT };
      const browser = createGatewayFolderBrowser({
        target,
        isCurrent: () => true,
        request: (path, init) => f.app.request(path, {
          method: init.method, signal: init.signal, body: init.body === undefined ? undefined : JSON.stringify(init.body),
          headers: { "content-type": "application/json", [contracts.CHAT_EXPECTED_TARGET_HEADER]: contracts.encodeChatExpectedTargetHeader({
            ownerId: target.ownerId, machineId: target.machineId, runtimeSlot: target.runtimeSlot,
          }) },
        }),
      });
      expect(await browser.listFolders({ computerId: COMPUTER, path: "" })).toMatchObject({
        status: "ok", entries: [{ name: "repo", isDir: true }],
      });
      const create = { computerId: COMPUTER, path: "repo", name: "child", requestId: "req_fixture_mkdir" };
      vi.stubEnv("MATRIX_MACHINE_ID", "same_slot_replacement");
      expect(await browser.mkdir(create)).toEqual({ status: "error", code: "target_changed" });
      expect(existsSync(join(f.home, "repo", "child"))).toBe(false);
      vi.stubEnv("MATRIX_MACHINE_ID", MACHINE);
      expect(await browser.mkdir(create)).toEqual({ status: "ok", computerId: COMPUTER, path: "repo/child" });
      expect(await projects.listManagedProjects({ ownerScope })).toMatchObject({ projects: [] });
      const opened = await browser.openFolder({ computerId: COMPUTER, path: "repo/child" });
      expect(opened).toMatchObject({ status: "ok", computerId: COMPUTER, path: "repo/child", projectId: expect.stringMatching(/^proj_/) });
      expect(await browser.openFolder({ computerId: COMPUTER, path: "repo/child" })).toEqual(opened);
      expect(await projects.listManagedProjects({ ownerScope })).toMatchObject({ projects: [{ localPath: join(f.home, "repo", "child") }] });
      expect(existsSync(join(f.home, "projects", "child"))).toBe(false);
    } finally { await db.destroy(); }
  });
});
