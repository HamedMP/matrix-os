import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { createFilesRootPolicy, registerFilesRootPolicy } from "../../packages/gateway/src/files-root.js";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { createFileTagsRecentsRepository } from "../../packages/gateway/src/files/tags-recents-repository.js";
import { registerFileTagsRecentsRoutes } from "../../packages/gateway/src/files/tags-recents-routes.js";
import { registerFileJobRoutes } from "../../packages/gateway/src/file-jobs/routes.js";
import { renameJournalPath } from "../../packages/gateway/src/file-jobs/batch-rename.js";
import { registerFileVersionRoutes } from "../../packages/gateway/src/files/versions-routes.js";

/**
 * D9 (spec 2800 §11, Hamed 15:1x): on This computer the Files root is the OS account's home (MATRIX_FILES_ROOT, set
 * by the local-profile launcher), minus ~/.ssh, keychains, MATRIX_HOME and matrix-node's state, plus matrix-node's
 * recommended secrets folders (t1jb: safe side). Enforced in the gateway's path checks, not hidden in the UI:
 * listings omit them, reads and writes refuse them (also through case variants and symlinks), and nothing can be
 * moved or copied into them. Unset, the root stays MATRIX_HOME and nothing changes (cloud).
 */
let home: string;
let matrixHome: string;
let release: () => void = () => undefined;

function seed(): void {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ws9-files-root-")));
  matrixHome = join(home, "Library/Application Support/Matrix");
  for (const dir of [".ssh", ".aws", ".config/matrix-node", ".config/editor", ".local/share/matrix-node", "projects/site", matrixHome]) {
    mkdirSync(join(home, dir.startsWith("/") ? dir.slice(home.length) : dir), { recursive: true });
  }
  writeFileSync(join(home, ".ssh/id_ed25519"), "PRIVATE");
  writeFileSync(join(home, ".aws/credentials"), "KEY");
  writeFileSync(join(home, ".config/editor/settings.json"), "{}");
  writeFileSync(join(home, "notes.md"), "# Notes\n");
  writeFileSync(join(matrixHome, "owner.json"), "{}");
  symlinkSync(join(home, ".ssh"), join(home, "keys"));
}

function routes(): Hono {
  const app = new Hono();
  registerFileRoutes(app, { homePath: home });
  return app;
}
const get = (app: Hono, route: string, params: Record<string, string>) => app.request(`${route}?${new URLSearchParams(params)}`);
// Real clients send Content-Length for a JSON body; the excluded answer only reads bodies that declare their size.
const post = (app: Hono, route: string, body: unknown) => {
  const json = JSON.stringify(body);
  return app.request(route, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(json)) }, body: json });
};
const names = async (response: Response) => ((await response.json()) as { entries: Array<{ name: string }> }).entries.map((entry) => entry.name).sort();

beforeEach(seed);
afterEach(() => {
  release();
  release = () => undefined;
  rmSync(home, { recursive: true, force: true });
});

describe("Files root policy", () => {
  it("keeps MATRIX_HOME as the root with no exclusions when MATRIX_FILES_ROOT is unset (cloud)", () => {
    const policy = createFilesRootPolicy({ matrixHome, env: {}, platform: "linux" });
    expect(policy).toMatchObject({ root: matrixHome, stateHome: matrixHome, separate: false });
    expect(policy.excluded).toEqual([]);
  });

  it("uses the configured home and computes the exclusions itself; the environment may only add", () => {
    const policy = createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home, MATRIX_FILES_EXCLUDE: join(home, "projects/private") }, platform: "darwin" });
    expect(policy).toMatchObject({ root: home, stateHome: matrixHome, separate: true });
    for (const path of [".ssh", ".gnupg", ".aws", ".config/matrix-node", ".local/state/matrix-node", ".local/share/matrix-node", "Library", "projects/private"]) {
      expect(policy.excluded).toContain(join(home, path));
    }
    expect(policy.excluded).toContain(matrixHome);
  });

  // Review P1: Windows aliases (trailing dots/spaces, 8.3 short names, ':' streams) defeat a string compare, and
  // Node's realpath doesn't canonicalise them. Until it is done properly, Windows keeps Files in MATRIX_HOME.
  it("keeps MATRIX_HOME on Windows until its path aliases are canonicalised", () => {
    const policy = createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "win32" });
    expect(policy).toMatchObject({ root: matrixHome, separate: false });
    expect(policy.excluded).toEqual([]);
  });

  it("refuses a relative or missing MATRIX_FILES_ROOT and keeps MATRIX_HOME", () => {
    expect(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: "relative/home" }, platform: "linux" }).root).toBe(matrixHome);
    expect(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: join(home, "missing") }, platform: "linux" }).root).toBe(matrixHome);
  });
});

describe("Files routes on This computer's home", () => {
  beforeEach(() => {
    release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "darwin" }));
  });

  it("lists the home without the excluded folders", async () => {
    const app = routes();
    const listed = await names(await get(app, "/api/files/list", { path: "" }));
    expect(listed).toEqual(expect.arrayContaining(["notes.md", "projects"]));
    for (const hidden of [".ssh", ".aws", "Library"]) expect(listed).not.toContain(hidden);
    expect(await names(await get(app, "/api/files/list", { path: ".config" }))).toEqual(["editor"]);
  });

  it("refuses to read excluded files, by any spelling or link", async () => {
    const app = routes();
    for (const path of [".ssh/id_ed25519", ".SSH/id_ed25519", "keys/id_ed25519", ".aws/credentials", "Library/Application Support/Matrix/owner.json"]) {
      const response = await get(app, "/api/files/stat", { path });
      expect(response.status, path).toBeGreaterThanOrEqual(400);
    }
    expect((await get(app, "/api/files/list", { path: ".ssh" })).status).toBeGreaterThanOrEqual(400);
  });

  // t1jb: an excluded path says it is excluded; it is never masked as missing.
  it("answers excluded paths as excluded, not missing", async () => {
    const app = routes();
    const read = await get(app, "/api/files/stat", { path: ".ssh/id_ed25519" });
    expect(read.status).toBe(403);
    expect(read.headers.get("x-files-excluded")).toBe("1");
    expect(await read.json()).toMatchObject({ code: "excluded" });
    const move = await post(app, "/api/files/rename", { from: "notes.md", to: "Library/notes.md" });
    expect(move.status).toBe(403);
    expect(move.headers.get("x-files-excluded")).toBe("1");
    const missing = await get(app, "/api/files/stat", { path: "projects/nothing-here.md" });
    expect(missing.headers.get("x-files-excluded")).toBeNull();
  });

  // Review P2: a body with no Content-Length (chunked) is never buffered past the mutation limit for the check.
  it("reads at most the mutation limit of a chunked body before the route's own limit answers", async () => {
    const app = routes();
    const chunk = new TextEncoder().encode(" ".repeat(64 * 1024));
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 4 * 1024 * 1024) { controller.close(); return; }
        pulled += chunk.length;
        controller.enqueue(chunk);
      },
    });
    const response = await app.request("/api/files/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body, duplex: "half" } as RequestInit);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(pulled).toBeLessThan(1024 * 1024);
  });

  it("never moves or copies anything into an excluded folder, and never moves or deletes one", async () => {
    const app = routes();
    expect((await post(app, "/api/files/rename", { from: "notes.md", to: ".ssh/notes.md" })).status).toBeGreaterThanOrEqual(400);
    expect((await post(app, "/api/files/copy", { from: "notes.md", to: ".aws/notes.md" })).status).toBeGreaterThanOrEqual(400);
    expect((await post(app, "/api/files/rename", { from: ".config", to: "config-moved" })).status).toBeGreaterThanOrEqual(400);
    expect((await post(app, "/api/files/delete", { path: ".config" })).status).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(home, ".ssh/notes.md"))).toBe(false);
    expect(existsSync(join(home, ".aws/notes.md"))).toBe(false);
    expect(existsSync(join(home, ".config/matrix-node"))).toBe(true);
    // Ordinary files still move.
    expect((await post(app, "/api/files/rename", { from: "notes.md", to: "projects/notes.md" })).status).toBeLessThan(300);
  });
});

// Part A fails closed: Files' own state (Trash, versions, tags, recents, jobs, search) must live in MATRIX_HOME, never
// in This computer's home. Until it does, those routes refuse when the root isn't MATRIX_HOME.
describe("Files state features on a separate root", () => {
  beforeEach(() => {
    release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "linux" }));
  });

  it("refuses versions, and writes nothing into the home", async () => {
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, stateHome: matrixHome });
    const refused = [
      await get(app, "/api/files/versions", { path: "notes.md" }),
    ];
    for (const response of refused) expect(response.status).toBe(503);
    expect(existsSync(join(home, "notes.md"))).toBe(true);
    expect(existsSync(join(home, ".trash"))).toBe(false);
    // Browsing still works.
    expect((await get(app, "/api/files/list", { path: "" })).status).toBe(200);
  });

  it("keeps every feature when the root is MATRIX_HOME (cloud)", async () => {
    const app = new Hono();
    registerFileRoutes(app, { homePath: matrixHome, stateHome: matrixHome });
    expect((await get(app, "/api/files/trash", {})).status).not.toBe(503);
  });
});

// Part B1: features that keep no state in the root come back on This computer's home.
describe("Files features with no state in the root (B1)", () => {
  beforeEach(() => {
    release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "darwin" }));
  });

  it("searches names in the home, never inside excluded folders", async () => {
    writeFileSync(join(home, "projects/site/notes-site.md"), "x");
    writeFileSync(join(home, ".aws/notes-aws.md"), "x");
    writeFileSync(join(matrixHome, "notes-matrix.md"), "x");
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, stateHome: matrixHome });
    const response = await get(app, "/api/files/search", { q: "notes" });
    expect(response.status).toBe(200);
    const found = ((await response.json()) as { results: Array<{ path: string }> }).results.map((result) => result.path);
    expect(found).toEqual(expect.arrayContaining(["notes.md", "projects/site/notes-site.md"]));
    expect(found.some((path) => path.includes("notes-aws") || path.includes("notes-matrix"))).toBe(false);
  });

  it("tags files in the home (state in Postgres) and refuses excluded ones", async () => {
    const pglite = await KyselyPGlite.create();
    const db = new Kysely<any>({ dialect: pglite.dialect });
    try {
      const repository = createFileTagsRecentsRepository(db);
      await repository.bootstrap();
      const app = new Hono();
      registerFileRoutes(app, { homePath: home, stateHome: matrixHome });
      registerFileTagsRecentsRoutes(app, { homePath: home, repository, ownerOf: () => "owner-1", enabled: () => true });
      expect((await post(app, "/api/files/tags", { path: "notes.md", tag: "red", on: true })).status).toBeLessThan(300);
      expect((await post(app, "/api/files/tags", { path: ".aws/credentials", tag: "red", on: true })).status).toBeGreaterThanOrEqual(400);
      // Review nit: the tag route itself refuses a path through a symlink into an excluded folder (resolved check
      // for writes), even without the Files routes' excluded answer in front of it.
      const tagsOnly = new Hono();
      registerFileTagsRecentsRoutes(tagsOnly, { homePath: home, repository, ownerOf: () => "owner-1", enabled: () => true });
      expect((await post(tagsOnly, "/api/files/tags", { path: "keys/id_ed25519", tag: "red", on: true })).status).toBeGreaterThanOrEqual(400);
      expect((await post(tagsOnly, "/api/files/tags", { path: "notes.md", tag: "blue", on: true })).status).toBeLessThan(300);
      expect((await get(app, "/api/files/recents", {})).status).toBe(200);
    } finally {
      await db.destroy();
    }
  });
});

// Part B2: file jobs on This computer's home. Archives are the user's own files; the batch-rename journal is Files'
// state and lives in MATRIX_HOME.
describe("File jobs on This computer's home (B2)", () => {
  beforeEach(() => {
    release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "darwin" }));
  });

  it("compresses and batch-renames in the home, keeping the rename journal in MATRIX_HOME", async () => {
    writeFileSync(join(home, "projects/site/a.txt"), "a");
    writeFileSync(join(home, "projects/site/b.txt"), "b");
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, stateHome: matrixHome });
    registerFileJobRoutes(app, { homePath: home, stateHome: matrixHome, enabled: () => true, ownerOf: () => "owner-1" });
    expect((await post(app, "/api/files/jobs/compress", { paths: ["notes.md"] })).status).toBeLessThan(300);
    const renamed = await post(app, "/api/files/jobs/batch-rename", { folder: "projects/site", renames: [{ from: "a.txt", to: "a2.txt" }, { from: "b.txt", to: "b2.txt" }] });
    expect(renamed.status).toBeLessThan(300);
    expect(existsSync(join(home, "projects/site/a2.txt"))).toBe(true);
    expect(existsSync(join(home, "system"))).toBe(false);
    expect(renameJournalPath(home, matrixHome).startsWith(`${matrixHome}/`)).toBe(true);
    expect(renameJournalPath(matrixHome, matrixHome)).toBe(join(matrixHome, "system/file-jobs/rename-journal.json"));
  });
});

// Part B3: Trash on This computer's home lives in MATRIX_HOME (system/files-trash/account-home), never ~/.trash.
describe("Trash on This computer's home (B3)", () => {
  beforeEach(() => {
    release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "linux" }));
  });

  it("moves to Trash in MATRIX_HOME, lists, restores and empties without writing into the home", async () => {
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, stateHome: matrixHome });
    const deleted = await post(app, "/api/files/delete", { path: "notes.md" });
    expect(deleted.status).toBeLessThan(300);
    const { trashPath } = (await deleted.json()) as { trashPath: string };
    expect(existsSync(join(home, "notes.md"))).toBe(false);
    expect(existsSync(join(home, ".trash"))).toBe(false);
    expect(existsSync(join(matrixHome, "system/files-trash/account-home", trashPath))).toBe(true);
    const listed = (await (await get(app, "/api/files/trash", {})).json()) as { entries: Array<{ trashPath: string; originalPath: string }> };
    expect(listed.entries.map((entry) => entry.originalPath)).toEqual(["notes.md"]);
    expect((await post(app, "/api/files/trash/restore", { trashPath })).status).toBeLessThan(300);
    expect(existsSync(join(home, "notes.md"))).toBe(true);
    const again = (await (await post(app, "/api/files/delete", { path: "notes.md" })).json()) as { trashPath: string };
    expect((await post(app, "/api/files/trash/empty", {})).status).toBeLessThan(300);
    expect(existsSync(join(matrixHome, "system/files-trash/account-home", again.trashPath))).toBe(false);
    expect(existsSync(join(home, ".trash"))).toBe(false);
  });
});

// Part B4: text search on This computer's home never reads past the exclusions (ripgrep would walk ~/Library).
describe("Text search on This computer's home (B4)", () => {
  beforeEach(() => {
    release = registerFilesRootPolicy(createFilesRootPolicy({ matrixHome, env: { MATRIX_FILES_ROOT: home }, platform: "darwin" }));
  });

  it("finds text in the home but nothing in excluded folders", async () => {
    mkdirSync(join(home, "Library/Notes"), { recursive: true });
    writeFileSync(join(home, "Library/Notes/private.txt"), "needle-7f3 in a keychain export\n");
    writeFileSync(join(home, "projects/site/plan.md"), "the needle-7f3 is here\n");
    writeFileSync(join(home, ".aws/credentials"), "needle-7f3\n");
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, stateHome: matrixHome });
    registerFileVersionRoutes(app, { homePath: matrixHome, textSearchRoot: home, enabled: () => true });
    const response = await get(app, "/api/files/text-search", { q: "needle-7f3" });
    expect(response.status).toBe(200);
    const paths = ((await response.json()) as { files: Array<{ path: string }> }).files.map((file) => file.path);
    expect(paths).toEqual(["projects/site/plan.md"]);
  });
});
