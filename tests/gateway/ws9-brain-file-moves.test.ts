import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withOwnerFileMutation } from "../../packages/gateway/src/owner-file-mutations.js";
import { registerFileJobRoutes } from "../../packages/gateway/src/file-jobs/routes.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";

describe("Files moves tracked by Brain", () => {
  const contents = "My own text\n\nLearned detail";
  const original = "brain/People/Family/Relatives/Ada.md";
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ws9-brain-move-"));
    await mkdir(join(home, "brain/People/Family/Relatives"), { recursive: true });
    await writeFile(join(home, original), contents);
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  type Move = { from: string; to: string };
  type Plan = { kind: "blocked" } | { kind: "untracked" } | { kind: "tracked"; commit(): Promise<void> };
  type Prepare = (ownerId: string, moves: readonly Move[]) => Promise<Plan>;
  function fileRoute(prepare: Prepare) {
    const app = new Hono();
    const deps = { homePath: home, getOwnerId: () => "owner-a", brainFileMoves: () => ({ prepare }) };
    registerFileRoutes(app, deps);
    return (from: string, to: string) => app.request("/api/files/rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ from, to }),
    });
  }

  it("publishes the directory before remapping its metadata and waits for the remap", async () => {
    const from = "brain/People/Family";
    const to = "brain/People/Archive";
    const moved = join(home, to, "Relatives/Ada.md");
    const reachedCommit = Promise.withResolvers<void>();
    const finishCommit = Promise.withResolvers<void>();
    const rename = fileRoute(async (ownerId, moves) => {
      expect(ownerId).toBe("owner-a");
      expect(moves).toEqual([expect.objectContaining({ from, to, identity: expect.objectContaining({ kind: "directory" }) })]);
      await expect(readFile(join(home, original), "utf8")).resolves.toBe(contents);
      return {
        kind: "tracked",
        async commit() {
          reachedCommit.resolve();
          await finishCommit.promise;
        },
      };
    });

    const response = rename(join(home, from), to);
    try {
      // The response must still be pending when the metadata write starts.
      expect(await Promise.race([reachedCommit.promise.then(() => "committing"), response.then(() => "answered")])).toBe("committing");
      await expect(readFile(moved, "utf8")).resolves.toBe(contents);
      let nextMutationRan = false;
      const nextMutation = withOwnerFileMutation(home, async () => { nextMutationRan = true; });
      await Promise.resolve();
      expect(nextMutationRan).toBe(false);
      finishCommit.resolve();
      expect((await response).status).toBe(200);
      await nextMutation;
      expect(nextMutationRan).toBe(true);
    } finally {
      finishCommit.resolve();
      await response;
    }
  });

  it("refuses a tracked move before writing the destination or touching the source", async () => {
    const prepare = vi.fn(async () => ({ kind: "blocked" as const }));
    const rename = fileRoute(prepare);
    const from = "brain/People/Family";
    const to = "exports/Family";
    expect((await rename(from, to)).status).toBe(409);
    expect(prepare).toHaveBeenCalledWith("owner-a", [expect.objectContaining({ from, to })], expect.any(Array));
    await expect(readFile(join(home, original), "utf8")).resolves.toBe(contents);
    await expect(access(join(home, "exports"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rolls the filesystem move back when the metadata transaction fails", async () => {
    const rename = fileRoute(async () => ({
      kind: "tracked",
      async commit() { throw new Error("metadata transaction failed"); },
    }));
    expect((await rename("brain/People/Family", "brain/Archive")).status).toBe(503);
    await expect(readFile(join(home, original), "utf8")).resolves.toBe(contents);
    await expect(access(join(home, "brain/Archive"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("checks the real source path when an in-home symlink aliases a tracked directory", async () => {
    await symlink(join(home, "brain/People"), join(home, "alias"), "dir");
    const prepare = vi.fn(async () => ({ kind: "blocked" as const }));
    const rename = fileRoute(prepare);
    expect((await rename("alias/Family", "Family")).status).toBe(409);
    expect(prepare).toHaveBeenCalledWith("owner-a", [expect.objectContaining({ from: "brain/People/Family", to: "Family" })], expect.any(Array));
    await expect(readFile(join(home, original), "utf8")).resolves.toBe(contents);
    await expect(access(join(home, "Family"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows an untracked move out of the vault", async () => {
    const move = fileRoute(async () => ({ kind: "untracked" }));
    await writeFile(join(home, "brain/Untracked.md"), "Owner notes");
    expect((await move("brain/Untracked.md", "notes/Untracked.md")).status).toBe(200);
    await expect(readFile(join(home, "notes/Untracked.md"), "utf8")).resolves.toBe("Owner notes");
  });

  it("keeps the original in place when Brain cannot check its provenance", async () => {
    const rename = fileRoute(async () => { throw new Error("tracking service unavailable"); });
    expect((await rename("brain/People/Family", "exports/Family")).status).toBe(503);
    await expect(readFile(join(home, original), "utf8")).resolves.toBe(contents);
    await expect(access(join(home, "exports"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not bypass Brain when a batch rename would move the entire vault", async () => {
    const app = new Hono();
    const prepare = vi.fn(async () => ({ kind: "blocked" as const }));
    const deps = { homePath: home, enabled: () => true, ownerOf: () => "owner-a", brainFileMoves: () => ({ prepare }) };
    registerFileRoutes(app, deps);
    registerFileJobRoutes(app, deps);
    const response = await app.request("/api/files/jobs/batch-rename", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder: "", renames: [{ from: "brain", to: "export" }] }),
    });
    expect(response.status).toBe(409);
    expect(prepare).toHaveBeenCalledWith("owner-a", [expect.objectContaining({ from: "brain", to: "export" })]);
    await expect(readFile(join(home, original), "utf8")).resolves.toBe(contents);
    await expect(access(join(home, "export"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
