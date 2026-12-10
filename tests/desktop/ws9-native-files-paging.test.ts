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

  it("keeps a first-page 409 an ordinary error", async () => {
    const { api } = apiAnswering([new AppError("conflict" as never, { httpStatus: 409 })]);
    const error = await nativeFilesProvider(api).list("").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FilesProviderError);
    expect(error).not.toBeInstanceOf(FilesListingChangedError);
  });
});
