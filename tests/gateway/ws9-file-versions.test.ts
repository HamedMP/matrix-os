import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { FileVersionsResponseSchema, FilesVersionRestoreResponseSchema } from "@matrix-os/contracts";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { registerWs9Routes } from "../../packages/gateway/src/server/ws9-routes.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, {
  cwd, encoding: "utf8",
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
}).trim();

describe("WS-9 B2 file versions", () => {
  let homePath: string;
  let app: Hono;

  function mount(flags = "all") {
    app = new Hono();
    registerFileRoutes(app, { homePath });
    registerWs9Routes(app, { homePath, env: { MATRIX_FLAGS: flags } });
  }

  beforeEach(() => {
    homePath = mkdtempSync(join(tmpdir(), "ws9-versions-"));
    mount();
  });

  afterEach(() => {
    rmSync(homePath, { recursive: true, force: true });
  });

  function initRepo() {
    git(homePath, "init", "-q");
    writeFileSync(join(homePath, "notes.md"), "first\n");
    git(homePath, "add", "notes.md");
    git(homePath, "commit", "-q", "-m", "first");
    writeFileSync(join(homePath, "notes.md"), "second\n");
    git(homePath, "commit", "-q", "-am", "second");
  }

  it("says No versions yet for a home without history instead of an empty success", async () => {
    writeFileSync(join(homePath, "notes.md"), "x");
    const body = FileVersionsResponseSchema.parse(await (await app.request("/api/files/versions?path=notes.md")).json());
    expect(body).toEqual({ status: "no_history", path: "notes.md" });
  });

  it("lists versions newest first", async () => {
    initRepo();
    const body = FileVersionsResponseSchema.parse(await (await app.request("/api/files/versions?path=notes.md")).json());
    expect(body.status).toBe("ok");
    expect(body.status === "ok" ? body.versions.map((version) => version.message) : []).toEqual(["second", "first"]);
  });

  it("reads a version's exact bytes", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    const response = await app.request(`/api/files/versions/${first}?path=notes.md`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("first\n");
  });

  it("refuses a non-hex commit and a path outside home", async () => {
    initRepo();
    expect((await app.request("/api/files/versions/HEAD~1?path=notes.md")).status).toBe(400);
    const restore = await app.request("/api/files/versions/restore", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "notes.md", commit: "--output=/tmp/x" }),
    });
    expect(restore.status).toBe(400);
    expect((await app.request("/api/files/versions?path=../etc/passwd")).status).toBe(400);
  });

  it("restores by writing the old bytes as a new version, so the restore can be undone", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    const before = git(homePath, "rev-parse", "HEAD");
    const response = await app.request("/api/files/versions/restore", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "notes.md", commit: first }),
    });
    expect(response.status).toBe(200);
    const { commit } = FilesVersionRestoreResponseSchema.parse(await response.json());
    expect(commit).not.toBe(before);
    expect(readFileSync(join(homePath, "notes.md"), "utf8")).toBe("first\n");
    const listed = FileVersionsResponseSchema.parse(await (await app.request("/api/files/versions?path=notes.md")).json());
    expect(listed.status === "ok" ? listed.versions.length : 0).toBe(3);
  });

  const restore = (path: string, commit: string) => app.request("/api/files/versions/restore", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, commit }),
  });

  it("keeps unsaved edits as a version before restoring an older one", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    writeFileSync(join(homePath, "notes.md"), "unsaved draft\n");
    expect((await restore("notes.md", first)).status).toBe(200);
    expect(readFileSync(join(homePath, "notes.md"), "utf8")).toBe("first\n");
    // The draft is one version back, so restoring is undoable.
    const draftCommit = git(homePath, "rev-parse", "HEAD~1");
    expect(git(homePath, "show", `${draftCommit}:notes.md`)).toBe("unsaved draft");
  });

  it("reads and restores a listed version from before a rename", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    git(homePath, "mv", "notes.md", "renamed.md");
    git(homePath, "commit", "-q", "-m", "rename");
    const listed = FileVersionsResponseSchema.parse(await (await app.request("/api/files/versions?path=renamed.md")).json());
    expect(listed.status === "ok" && listed.versions.some((version) => version.commit === first)).toBe(true);
    const read = await app.request(`/api/files/versions/${first}?path=renamed.md`);
    expect(read.status).toBe(200);
    expect(await read.text()).toBe("first\n");
    expect((await restore("renamed.md", first)).status).toBe(200);
    expect(readFileSync(join(homePath, "renamed.md"), "utf8")).toBe("first\n");
  });

  it("never follows a dangling symlink out of the home when restoring", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    const outside = mkdtempSync(join(tmpdir(), "ws9-outside-"));
    try {
      unlinkSync(join(homePath, "notes.md"));
      // notes.md now points at a file outside the home that doesn't exist yet.
      symlinkSync(join(outside, "planted.md"), join(homePath, "notes.md"));
      const response = await restore("notes.md", first);
      expect(response.status).toBe(400);
      expect(existsSync(join(outside, "planted.md"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // Detects: the parent folder swapped for a link out of the home between the path check and the write.
  it("refuses a restore whose parent folder was replaced by a symlink while it ran", async () => {
    git(homePath, "init", "-q");
    mkdirSync(join(homePath, "docs"));
    writeFileSync(join(homePath, "docs/notes.md"), "first\n");
    git(homePath, "add", "docs/notes.md");
    git(homePath, "commit", "-q", "-m", "first");
    const first = git(homePath, "rev-parse", "HEAD");
    const outside = mkdtempSync(join(tmpdir(), "ws9-outside-"));
    try {
      // The swap happens inside the restore: its "save the current version" commit runs this hook.
      writeFileSync(join(homePath, ".git/hooks/pre-commit"), `#!/bin/sh\nmv "${homePath}/docs" "${homePath}/docs.real" && ln -s "${outside}" "${homePath}/docs"\n`, { mode: 0o755 });
      writeFileSync(join(homePath, "docs/notes.md"), "unsaved draft\n");
      const response = await restore("docs/notes.md", first);
      expect(response.status).toBe(400);
      expect(lstatSync(join(homePath, "docs")).isSymbolicLink()).toBe(true);
      expect(readdirSync(outside)).toEqual([]);
      expect(readdirSync(join(homePath, "docs.real"))).toEqual(["notes.md"]);
      expect(readFileSync(join(homePath, "docs.real/notes.md"), "utf8")).toBe("unsaved draft\n");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  // Detects: a sync or app save landing between "save the current version" and the replace, and being overwritten.
  it("holds the file's publish lock from saving the current version through the restore commit", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    const seen = join(homePath, "locks-seen.txt");
    // Both of the restore's commits run this hook: it records the lock files that exist at that moment.
    writeFileSync(join(homePath, ".git/hooks/pre-commit"), `#!/bin/sh\nls "${homePath}/.cache/matrix-file-locks" 2>/dev/null | grep -c '\\.lock$' >> "${seen}"\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(homePath, "notes.md"), "unsaved draft\n");
    expect((await restore("notes.md", first)).status).toBe(200);
    expect(readFileSync(seen, "utf8").trim().split("\n")).toEqual(["1", "1"]);
    // Released afterwards: another writer gets it at once.
    const { withOwnerFilePublishLock } = await import("../../packages/gateway/src/owner-file-mutations.js");
    await expect(withOwnerFilePublishLock(homePath, join(homePath, "notes.md"), async () => "free", { timeoutMs: 500 })).resolves.toBe("free");
  });

  it("answers 503 and changes nothing while another writer holds the file's publish lock", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    const head = git(homePath, "rev-parse", "HEAD");
    const { withOwnerFilePublishLock } = await import("../../packages/gateway/src/owner-file-mutations.js");
    const status = await withOwnerFilePublishLock(homePath, join(homePath, "notes.md"), async () => (await restore("notes.md", first)).status);
    expect(status).toBe(503);
    expect(readFileSync(join(homePath, "notes.md"), "utf8")).toBe("second\n");
    expect(git(homePath, "rev-parse", "HEAD")).toBe(head);
  }, 20_000);

  it("restores a file in a subfolder and leaves no temp file behind", async () => {
    git(homePath, "init", "-q");
    mkdirSync(join(homePath, "docs"));
    writeFileSync(join(homePath, "docs/notes.md"), "first\n");
    git(homePath, "add", "docs/notes.md");
    git(homePath, "commit", "-q", "-m", "first");
    const first = git(homePath, "rev-parse", "HEAD");
    writeFileSync(join(homePath, "docs/notes.md"), "second\n");
    git(homePath, "commit", "-q", "-am", "second");
    expect((await restore("docs/notes.md", first)).status).toBe(200);
    expect(readFileSync(join(homePath, "docs/notes.md"), "utf8")).toBe("first\n");
    expect(readdirSync(join(homePath, "docs"))).toEqual(["notes.md"]);
  });

  // Detects: a filename with git pathspec syntax matching other files' history, or staging them on restore.
  it.each(["*.md", ":(glob)**", ":!notes.md", ":(top)"])("treats the filename %s literally in history and restore", async (name) => {
    initRepo();
    writeFileSync(join(homePath, name), "odd one\n");
    git(homePath, "--literal-pathspecs", "add", "--", name);
    git(homePath, "--literal-pathspecs", "commit", "-q", "-m", "odd file", "--", name);
    const odd = git(homePath, "rev-parse", "HEAD");
    writeFileSync(join(homePath, "secret.md"), "s\n");
    git(homePath, "add", "secret.md");
    git(homePath, "commit", "-q", "-m", "protected subject");
    const query = new URLSearchParams({ path: name });
    const listed = FileVersionsResponseSchema.parse(await (await app.request(`/api/files/versions?${query}`)).json());
    expect(listed.status === "ok" ? listed.versions.map((version) => version.message) : null).toEqual(["odd file"]);

    // The app bridge lists through the same service, without rename following.
    const { listAppFileVersions } = await import("../../packages/gateway/src/app-files/version-ops.js");
    const bridged = await listAppFileVersions(homePath, name);
    expect(bridged.status === "ok" ? bridged.versions.map((version) => version.message) : null).toEqual(["odd file"]);

    // A restore stages and commits that one file: other files' unsaved edits stay unsaved.
    writeFileSync(join(homePath, "notes.md"), "unsaved in another file\n");
    writeFileSync(join(homePath, name), "newer\n");
    expect((await restore(name, odd)).status).toBe(200);
    expect(readFileSync(join(homePath, name), "utf8")).toBe("odd one\n");
    expect(git(homePath, "status", "--porcelain", "--", "notes.md")).toBe("M notes.md");
    expect(git(homePath, "show", "--name-only", "--format=", "HEAD")).toBe(name);
  });

  it("refuses a restore inside a fenced project, as the write route does", async () => {
    initRepo();
    const first = git(homePath, "rev-list", "--max-parents=0", "HEAD");
    const { ProjectFenceError } = await import("../../packages/gateway/src/collaboration/project-fence.js");
    const { projectWriteAdmission } = await import("../../packages/gateway/src/files/versions-routes.js");
    app = new Hono();
    registerFileRoutes(app, { homePath });
    registerWs9Routes(app, {
      homePath, env: { MATRIX_FLAGS: "all" },
      admitWrite: projectWriteAdmission({
        withPaths: async () => { throw new ProjectFenceError("fenced"); },
        withStoredPaths: async () => { throw new ProjectFenceError("fenced"); },
      } as never, () => "owner-1"),
    });
    expect((await restore("notes.md", first)).status).toBe(409);
    expect(readFileSync(join(homePath, "notes.md"), "utf8")).toBe("second\n");
  });

  it("answers 503 unavailable when the flag is off", async () => {
    initRepo();
    mount("studio_v2");
    expect((await app.request("/api/files/versions?path=notes.md")).status).toBe(503);
  });
});
