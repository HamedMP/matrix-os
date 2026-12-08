import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { FilesRecentsResponseSchema, FilesTagsResponseSchema } from "@matrix-os/contracts";
import { createFileTagsRecentsRepository, FileTagsLimitError } from "../../packages/gateway/src/files/tags-recents-repository.js";
import { registerFileTagsRecentsRoutes } from "../../packages/gateway/src/files/tags-recents-routes.js";
import { notifyFilesMoved, setFilesMovedListener } from "../../packages/gateway/src/files/files-moved.js";
import { createMovesFollower, PENDING_MOVES_MAX } from "../../packages/gateway/src/files/moves-follower.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";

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

  it("moves tags and Recent entries for a whole batch at once, swaps included", async () => {
    await repository.setTag("owner-1", "shots/a.png", "red", true);
    await repository.setTag("owner-1", "shots/b.png", "blue", true);
    await repository.setTag("owner-1", "shots/b.png", "red", true);
    await repository.setTag("owner-1", "shots/c.png", "green", true);
    // A tag left behind by a file that used to have the target's name gives way.
    await repository.setTag("owner-1", "shots/d.png", "gray", true);
    await repository.setTag("owner-1", "shots/untouched.png", "purple", true);
    await repository.recordOpen("owner-1", "shots/a.png");
    await repository.movePaths("owner-1", [
      { from: "shots/a.png", to: "shots/b.png" },
      { from: "shots/b.png", to: "shots/a.png" },
      { from: "shots/c.png", to: "shots/d.png" },
    ]);
    expect((await repository.tagsInDir("owner-1", "shots")).tags).toEqual([
      { path: "shots/a.png", tag: "blue" },
      { path: "shots/a.png", tag: "red" },
      { path: "shots/b.png", tag: "red" },
      { path: "shots/d.png", tag: "green" },
      { path: "shots/untouched.png", tag: "purple" },
    ]);
    expect((await repository.recents("owner-1")).recents.map((entry) => entry.path)).toEqual(["shots/b.png"]);
  });

  it("a rename through the file routes takes the file's tags and Recent entry along", async () => {
    writeFileSync(join(homePath, "plan.md"), "# Plan");
    await repository.setTag("owner-1", "plan.md", "red", true);
    await repository.recordOpen("owner-1", "plan.md");
    const files = new Hono();
    registerFileRoutes(files, { homePath, getOwnerId: () => "owner-1", onMoved: notifyFilesMoved });
    const rename = (from: string, to: string) => files.request("/api/files/rename", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from, to }) });
    const release = setFilesMovedListener((ownerId, moves) => repository.movePaths(ownerId, moves));
    try {
      // Any caller of the rename API, not only the Files window; the path is stored home-relative however it was written.
      expect((await rename("./plan.md", "roadmap.md")).status).toBe(200);
      expect((await repository.filesWithTag("owner-1", "red")).tags.map((entry) => entry.path)).toEqual(["roadmap.md"]);
      expect((await repository.recents("owner-1")).recents.map((entry) => entry.path)).toEqual(["roadmap.md"]);
      // A rename that did not happen moves nothing.
      expect((await rename("missing.md", "other.md")).status).toBe(404);
      expect((await repository.filesWithTag("owner-1", "red")).tags.map((entry) => entry.path)).toEqual(["roadmap.md"]);
    } finally {
      release();
    }
    // Storage that fails is logged; the rename itself stands.
    const releaseFailing = setFilesMovedListener(async () => { throw new Error("database down"); });
    try {
      expect((await rename("roadmap.md", "final.md")).status).toBe(200);
      expect(existsSync(join(homePath, "final.md"))).toBe(true);
    } finally {
      releaseFailing();
    }
  });

  // Detects: tags and Recent files stranded at the old path when their database fails right after a rename.
  describe("following a rename while the database fails", () => {
    const pendingFile = () => join(homePath, "system/file-jobs/moves-pending.json");
    const redPaths = async () => (await repository.filesWithTag("owner-1", "red")).tags.map((entry) => entry.path);
    /** The repository behind a database that fails the next `failures` calls. */
    function flaky(failures: number) {
      const state = { failures, calls: 0 };
      const apply = async (ownerId: string, moves: ReadonlyArray<{ from: string; to: string }>, moveId: string, late: boolean) => {
        state.calls += 1;
        if (state.failures > 0) {
          state.failures -= 1;
          throw new Error("database down");
        }
        await repository.movePaths(ownerId, moves, moveId, { merge: late });
      };
      return { state, apply };
    }

    it("retries a failed update, and the tags arrive without anything left waiting", async () => {
      await repository.setTag("owner-1", "a.md", "red", true);
      const { state, apply } = flaky(2);
      const follower = createMovesFollower({ homePath, apply, retryDelaysMs: [0, 0] });
      await follower.follow("owner-1", [{ from: "a.md", to: "b.md" }]);
      expect(state.calls).toBe(3);
      expect(await redPaths()).toEqual(["b.md"]);
      expect(existsSync(pendingFile())).toBe(false);
    });

    it("records a move that failed three times and replays the waiting moves in order on the next start", async () => {
      await repository.setTag("owner-1", "a.md", "red", true);
      const down = flaky(Number.POSITIVE_INFINITY);
      const follower = createMovesFollower({ homePath, apply: down.apply, retryDelaysMs: [0, 0] });
      await follower.follow("owner-1", [{ from: "a.md", to: "b.md" }]);
      expect(down.state.calls).toBe(3);
      // A second rename while the first still waits goes behind it, never ahead.
      await follower.follow("owner-1", [{ from: "b.md", to: "c.md" }]);
      expect(await redPaths()).toEqual(["a.md"]);
      expect(JSON.parse(readFileSync(pendingFile(), "utf8")).map((record: { moves: unknown }) => record.moves)).toEqual([[{ from: "a.md", to: "b.md" }], [{ from: "b.md", to: "c.md" }]]);

      // The gateway restarts with the database back.
      const restarted = createMovesFollower({ homePath, apply: flaky(0).apply, retryDelaysMs: [0, 0] });
      expect(await restarted.replay()).toBe(2);
      expect(await redPaths()).toEqual(["c.md"]);
      expect(existsSync(pendingFile())).toBe(false);
      expect(await restarted.replay()).toBe(0);
    });

    it("a rename after the database returns first applies what was waiting", async () => {
      await repository.setTag("owner-1", "a.md", "red", true);
      const outage = flaky(3);
      const follower = createMovesFollower({ homePath, apply: outage.apply, retryDelaysMs: [0, 0] });
      await follower.follow("owner-1", [{ from: "a.md", to: "b.md" }]);
      expect(existsSync(pendingFile())).toBe(true);
      await follower.follow("owner-1", [{ from: "b.md", to: "c.md" }]);
      expect(await redPaths()).toEqual(["c.md"]);
      expect(existsSync(pendingFile())).toBe(false);
    });

    // Detects: a rename replayed after an outage wiping the tags and Recent entry given to the file under its new name meanwhile.
    it("a replayed rename merges into what the destination was given since, instead of replacing it", async () => {
      await repository.setTag("owner-1", "a.md", "red", true);
      await repository.recordOpen("owner-1", "a.md");
      const outage = flaky(3);
      const follower = createMovesFollower({ homePath, apply: outage.apply, retryDelaysMs: [0, 0] });
      await follower.follow("owner-1", [{ from: "a.md", to: "b.md" }]);
      expect(existsSync(pendingFile())).toBe(true);
      // The database is back. The file is tagged and opened under its new name before any other rename happens.
      await repository.setTag("owner-1", "b.md", "blue", true);
      await repository.recordOpen("owner-1", "b.md");
      const openedAsB = (await repository.recents("owner-1")).recents.find((entry) => entry.path === "b.md")!.openedAt;
      await follower.follow("owner-1", [{ from: "x.md", to: "y.md" }]);
      expect(existsSync(pendingFile())).toBe(false);
      const tags = (await repository.tagsInDir("owner-1", "")).tags;
      expect(tags).toEqual([{ path: "b.md", tag: "blue" }, { path: "b.md", tag: "red" }]);
      const recents = (await repository.recents("owner-1")).recents;
      expect(recents.map((entry) => entry.path)).toEqual(["b.md"]);
      expect(recents[0]!.openedAt).toBe(openedAsB);
    });

    it("a rename applied on time still clears stale rows left at its destination", async () => {
      await repository.setTag("owner-1", "a.md", "red", true);
      await repository.setTag("owner-1", "b.md", "blue", true);
      const follower = createMovesFollower({ homePath, apply: flaky(0).apply, retryDelaysMs: [0, 0] });
      await follower.follow("owner-1", [{ from: "a.md", to: "b.md" }]);
      expect((await repository.tagsInDir("owner-1", "")).tags).toEqual([{ path: "b.md", tag: "red" }]);
    });

    it("applies a move once even when it is delivered twice (a swap must not swap back)", async () => {
      await repository.setTag("owner-1", "a.md", "red", true);
      await repository.setTag("owner-1", "b.md", "blue", true);
      const swap = [{ from: "a.md", to: "b.md" }, { from: "b.md", to: "a.md" }];
      await repository.movePaths("owner-1", swap, "0b0e6f0e-6a55-4c1c-9d57-0c9f4a8f1a11");
      await repository.movePaths("owner-1", swap, "0b0e6f0e-6a55-4c1c-9d57-0c9f4a8f1a11");
      expect(await redPaths()).toEqual(["b.md"]);
      // A different move of the same paths is a new move.
      await repository.movePaths("owner-1", swap, "7a1f1c56-1d0b-4d0e-8a43-3d7f5d0f2b22");
      expect(await redPaths()).toEqual(["a.md"]);
    });

    it("stops recording at its cap instead of growing without bound", async () => {
      const down = flaky(Number.POSITIVE_INFINITY);
      const follower = createMovesFollower({ homePath, apply: down.apply, retryDelaysMs: [0, 0] });
      mkdirSync(join(homePath, "system/file-jobs"), { recursive: true });
      writeFileSync(pendingFile(), JSON.stringify(Array.from({ length: PENDING_MOVES_MAX - 1 }, (_, index) => ({ id: randomUUID(), ownerId: "owner-1", moves: [{ from: `f${index}`, to: `g${index}` }] }))));
      for (const name of ["x", "y", "z"]) await follower.follow("owner-1", [{ from: name, to: `${name}2` }]);
      const waiting = JSON.parse(readFileSync(pendingFile(), "utf8")) as Array<{ moves: Array<{ from: string }> }>;
      expect(waiting).toHaveLength(PENDING_MOVES_MAX);
      expect(waiting.at(-1)?.moves[0]?.from).toBe("x");
    });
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
