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

  // Codex r3: the round-3 gateway routes, on Electron as on the Web.
  function recordingApi(answers: Array<unknown>) {
    const calls: Array<{ method: string; path: string; body?: unknown; headers?: Record<string, string> }> = [];
    const answer = () => {
      const next = answers.shift();
      if (next instanceof AppError) throw next;
      return next;
    };
    const api = {
      async post(path: string, body: unknown, options?: { headers?: Record<string, string> }) { calls.push({ method: "POST", path, body, headers: options?.headers }); return answer(); },
      async putBytes(path: string, _body: Blob, headers: Record<string, string>) { calls.push({ method: "PUT", path, headers }); return answer(); },
    } as never;
    return { api, calls };
  }

  it("marks relay writes so a computer with transfers off refuses them (Codex r3 P1)", async () => {
    const { api, calls } = recordingApi([{}, {}, {}]);
    const mutate = nativeFilesProvider(api).mutate!;
    await mutate.mkdir("a", { transfer: true });
    await mutate.write("a/b.txt", new Blob(["x"]), { replace: false, transfer: true });
    await mutate.mkdir("c");
    expect(calls[0]).toMatchObject({ path: "/api/files/mkdir", headers: { "x-matrix-file-transfer": "1" } });
    expect(calls[1]?.headers?.["x-matrix-file-transfer"]).toBe("1");
    expect(calls[2]?.headers?.["x-matrix-file-transfer"]).toBeUndefined();
  });

  it("creates a new folder exclusively and removes only that empty folder on cancel (Codex r3 P0)", async () => {
    const { api, calls } = recordingApi([{ ok: true, path: "untitled folder", identity: "1:2:3" }, new AppError("conflict" as never, { httpStatus: 409 }), { ok: true, removed: true }, { ok: true, removed: false }]);
    const mutate = nativeFilesProvider(api).mutate!;
    await expect(mutate.mkdirNew!("untitled folder")).resolves.toEqual({ identity: "1:2:3" });
    await expect(mutate.mkdirNew!("untitled folder")).resolves.toBe("exists");
    await expect(mutate.removeNewFolder!("untitled folder", "1:2:3")).resolves.toBe(true);
    await expect(mutate.removeNewFolder!("untitled folder", "1:2:3")).resolves.toBe(false);
    expect(calls.map((call) => call.path)).toEqual(["/api/files/mkdir-exclusive", "/api/files/mkdir-exclusive", "/api/files/rmdir-if-new", "/api/files/rmdir-if-new"]);
    expect(calls[2]?.body).toEqual({ path: "untitled folder", identity: "1:2:3" });
  });

  it("repeats a conditional trash with its key, and a recover-only 404 means nothing was trashed (Codex r3 P1)", async () => {
    const { api, calls } = recordingApi([{ trashPath: ".trash/a" }, new AppError("not_found" as never, { httpStatus: 404 })]);
    const mutate = nativeFilesProvider(api).mutate!;
    const expect1 = { size: 1, sha256: "b".repeat(64) };
    const key = "6f1c4c8e-6a0b-4b9a-9d2c-1e2f3a4b5c6d";
    await expect(mutate.trashIfUnchanged!("a", expect1, undefined, { key })).resolves.toEqual({ trashPath: ".trash/a" });
    await expect(mutate.trashIfUnchanged!("a", expect1, undefined, { key, recoverOnly: true })).resolves.toBe("changed");
    expect(calls[0]?.body).toEqual({ path: "a", expect: expect1, key });
    expect(calls[1]?.body).toEqual({ path: "a", expect: expect1, key, recoverOnly: true });
  });

  it("keeps a first-page 409 an ordinary error", async () => {
    const { api } = apiAnswering([new AppError("conflict" as never, { httpStatus: 409 })]);
    const error = await nativeFilesProvider(api).list("").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FilesProviderError);
    expect(error).not.toBeInstanceOf(FilesListingChangedError);
  });
});
