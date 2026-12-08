import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { FilesRecentsResponseSchema, FilesTagsResponseSchema } from "@matrix-os/contracts";
import { createFileTagsRecentsRepository, FileTagsLimitError } from "../../packages/gateway/src/files/tags-recents-repository.js";
import { registerFileTagsRecentsRoutes } from "../../packages/gateway/src/files/tags-recents-routes.js";

describe("WS-9 B3 file tags and recents", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let db: Kysely<any>;
  let repository: ReturnType<typeof createFileTagsRecentsRepository>;
  let homePath: string;
  let app: Hono;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    db = new Kysely<any>({ dialect: pglite.dialect });
    repository = createFileTagsRecentsRepository(db);
    await repository.bootstrap();
    await repository.bootstrap();
    homePath = mkdtempSync(join(tmpdir(), "ws9-tags-"));
    app = new Hono();
    registerFileTagsRecentsRoutes(app, { homePath, repository, ownerOf: () => "owner-1", enabled: () => true });
  });

  afterEach(async () => {
    await db.destroy();
    rmSync(homePath, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("tags idempotently, lists a folder's direct entries and the files with a tag", async () => {
    expect((await post("/api/files/tags", { path: "docs/a.md", tag: "red", on: true })).status).toBe(200);
    expect((await post("/api/files/tags", { path: "docs/a.md", tag: "red", on: true })).status).toBe(200);
    await post("/api/files/tags", { path: "docs/sub/b.md", tag: "red", on: true });
    await post("/api/files/tags", { path: "docs/a.md", tag: "blue", on: true });
    const inDocs = FilesTagsResponseSchema.parse(await (await app.request("/api/files/tags?dir=docs")).json());
    expect(inDocs.tags).toEqual([{ path: "docs/a.md", tag: "blue" }, { path: "docs/a.md", tag: "red" }]);
    const red = FilesTagsResponseSchema.parse(await (await app.request("/api/files/tags?tag=red")).json());
    expect(red.tags.map((entry) => entry.path).sort()).toEqual(["docs/a.md", "docs/sub/b.md"]);
    await post("/api/files/tags", { path: "docs/a.md", tag: "red", on: false });
    expect(FilesTagsResponseSchema.parse(await (await app.request("/api/files/tags?tag=red")).json()).tags.map((entry) => entry.path)).toEqual(["docs/sub/b.md"]);
  });

  it("moves tags with a renamed folder", async () => {
    await repository.setTag("owner-1", "docs/sub/b.md", "green", true);
    await repository.setTag("owner-1", "docsx/c.md", "green", true);
    expect((await post("/api/files/tags/move", { from: "docs", to: "notes" })).status).toBe(200);
    const green = await repository.filesWithTag("owner-1", "green");
    expect(green.tags.map((entry) => entry.path).sort()).toEqual(["docsx/c.md", "notes/sub/b.md"]);
  });

  it("refuses an unknown tag, a path outside home and a denied path", async () => {
    expect((await post("/api/files/tags", { path: "a.md", tag: "pink", on: true })).status).toBe(400);
    expect((await post("/api/files/tags", { path: "../etc/passwd", tag: "red", on: true })).status).toBe(400);
    expect((await post("/api/files/tags", { path: "data/browser-profiles/x", tag: "red", on: true })).status).toBe(400);
  });

  it("refuses the 10,001st tag", async () => {
    await sql`INSERT INTO file_tags (owner_id, path, tag) SELECT 'owner-1', 'f' || g, 'red' FROM generate_series(1, 10000) AS g`.execute(db);
    await expect(repository.setTag("owner-1", "one-more.md", "red", true)).rejects.toBeInstanceOf(FileTagsLimitError);
    expect((await post("/api/files/tags", { path: "one-more.md", tag: "blue", on: true })).status).toBe(409);    // Re-applying a tag the file already has still succeeds at the cap.
    await expect(repository.setTag("owner-1", "f1", "red", true)).resolves.toBeUndefined();
  });

  it("moves Recent entries with a rename, including files inside a renamed folder", async () => {
    await repository.recordOpen("owner-1", "notes/a.md");
    await repository.recordOpen("owner-1", "notes/sub/b.md");
    await repository.recordOpen("owner-1", "archive/old.md");
    await repository.recordOpen("owner-1", "archive");
    await repository.moveTags("owner-1", "notes", "archive");
    const paths = (await repository.recents("owner-1")).recents.map((entry) => entry.path).sort();
    expect(paths).toEqual(["archive/a.md", "archive/sub/b.md"]);
  });

  it("keeps the 200 most recent opens, newest first, even with concurrent writers", async () => {
    for (let index = 0; index < 205; index += 1) await repository.recordOpen("owner-1", `f${index}.md`);
    await Promise.all([repository.recordOpen("owner-1", "x.md"), repository.recordOpen("owner-1", "y.md")]);
    const count = await sql<{ count: string }>`SELECT count(*)::text AS count FROM file_recents WHERE owner_id = 'owner-1'`.execute(db);
    expect(Number(count.rows[0]!.count)).toBe(200);
    expect((await post("/api/files/recents", { path: "notes.md" })).status).toBe(200);
    const recents = FilesRecentsResponseSchema.parse(await (await app.request("/api/files/recents")).json());
    expect(recents.recents).toHaveLength(200);
    expect(recents.recents[0]!.path).toBe("notes.md");
  });

  it("answers 503 unavailable when the flag is off", async () => {
    const off = new Hono();
    registerFileTagsRecentsRoutes(off, { homePath, repository, ownerOf: () => "owner-1", enabled: () => false });
    expect((await off.request("/api/files/recents")).status).toBe(503);
  });
});
