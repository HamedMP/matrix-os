import { describe, expect, it } from "vitest";
import { FilesListingChangedError, FilesProviderError, listWholeFolder } from "@matrix-os/ui/files-explorer";
import { AppError } from "../../desktop/src/shared/app-error";
import { nativeFilesProvider } from "../../desktop/src/renderer/src/features/files/Ws9NativeFiles";

/**
 * Codex r2 P1: the gateway answers a cursor whose listing snapshot expired with 409.
 * The Web provider restarts paging; Electron's must too, instead of failing the folder.
 */
function apiAnswering(pages: Array<unknown | AppError>) {
  const calls: string[] = [];
  return {
    calls,
    api: {
      async get(path: string) {
        calls.push(path);
        const next = pages.shift();
        if (next instanceof AppError) throw next;
        return next;
      },
    } as never,
  };
}

const entry = (name: string) => ({ name, type: "file", size: 1, gitStatus: null, modified: "2026-12-08T00:00:00.000Z" });

describe("WS-9 Electron Files paging", () => {
  it("turns a cursor's 409 into the restart signal", async () => {
    const { api } = apiAnswering([new AppError("conflict" as never, { httpStatus: 409 })]);
    await expect(nativeFilesProvider(api).list("", { cursor: "c1" })).rejects.toBeInstanceOf(FilesListingChangedError);
  });

  it("restarts a long folder from page one when its snapshot expires", async () => {
    const { api, calls } = apiAnswering([
      { path: "", entries: [entry("a")], nextCursor: "c1" },
      new AppError("conflict" as never, { httpStatus: 409 }),
      { path: "", entries: [entry("a")], nextCursor: "c2" },
      { path: "", entries: [entry("b")], nextCursor: null },
    ]);
    const listing = await listWholeFolder(nativeFilesProvider(api), "", { max: 100 });
    expect(listing.entries.map((item) => item.name)).toEqual(["a", "b"]);
    expect(calls.filter((path) => !path.includes("cursor"))).toHaveLength(2);
  });

  it("trashes a moved source only if it is unchanged, so an Electron move can finish (Codex r2 P0)", async () => {
    const posts: Array<{ path: string; body: unknown }> = [];
    const answers: Array<unknown> = [{ trashPath: ".trash/a.md", entryId: "e1" }, new AppError("conflict" as never, { httpStatus: 409 })];
    const api = {
      async post(path: string, body: unknown) {
        posts.push({ path, body });
        const next = answers.shift();
        if (next instanceof AppError) throw next;
        return next;
      },
    } as never;
    const mutate = nativeFilesProvider(api).mutate!;
    const expect1 = { size: 3, sha256: "a".repeat(64) };
    await expect(mutate.trashIfUnchanged!("a.md", expect1)).resolves.toEqual({ trashPath: ".trash/a.md", entryId: "e1" });
    expect(posts[0]).toEqual({ path: "/api/files/delete-if-unchanged", body: { path: "a.md", expect: expect1 } });
    await expect(mutate.trashIfUnchanged!("b.md", expect1)).resolves.toBe("changed");
  });

  it("keeps a first-page 409 an ordinary error", async () => {
    const { api } = apiAnswering([new AppError("conflict" as never, { httpStatus: 409 })]);
    const error = await nativeFilesProvider(api).list("").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FilesProviderError);
    expect(error).not.toBeInstanceOf(FilesListingChangedError);
  });
});
