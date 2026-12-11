import { describe, expect, it } from "vitest";
import * as studio from "@matrix-os/contracts/studio";

const request = { computerId: "ssh:ci", path: "work/Repos" };
const page = {
  status: "ok",
  ...request,
  entries: [{ name: "Matrix OS", isDir: true, isGitRepo: true, branch: "topic/ux" }],
  truncated: true,
  nextCursor: "c_page-2",
};

describe("Studio folder browser contract", () => {
  it("round-trips an exact computer, home root, hidden flag and opaque cursor", () => {
    expect(studio.StudioListFoldersRequestSchema.parse({ computerId: "local", path: "" }))
      .toEqual({ computerId: "local", path: "" });
    const hiddenPage = { ...request, includeHidden: true, cursor: "c_page-2" };
    expect(studio.StudioListFoldersRequestSchema.parse(hiddenPage)).toEqual(hiddenPage);
    expect(studio.StudioListFoldersResultSchema.parse(page)).toEqual(page);
    expect(studio.StudioListFoldersResultSchema.parse({ ...page, nextCursor: undefined }).truncated).toBe(true);
  });

  it("rejects fallback computers, noncanonical paths and caller-supplied authority", () => {
    for (const computerId of ["all", "primary", "ssh:CI", "computer:main/old"]) {
      expect(studio.StudioListFoldersRequestSchema.safeParse({ ...request, computerId }).success).toBe(false);
    }
    for (const path of ["/home/user", "work//old", "work/../other", "work/./old", "work\\old", "x\u0000y", "x".repeat(1025)]) {
      expect(studio.StudioListFoldersRequestSchema.safeParse({ ...request, path }).success, JSON.stringify(path)).toBe(false);
    }
    expect(studio.StudioListFoldersRequestSchema.safeParse({ ...request, ownerId: "foreign-owner" }).success).toBe(false);
    expect(studio.StudioListFoldersRequestSchema.safeParse({ ...request, cursor: "bad cursor/" }).success).toBe(false);
    expect(studio.StudioListFoldersRequestSchema.safeParse({ ...request, cursor: "x".repeat(513) }).success).toBe(false);
  });

  it("requires safe unique child names and valid Git metadata in a bounded page", () => {
    for (const name of ["", ".", "..", "dir/child", "dir\\child", "bad\nname", "x".repeat(256)]) {
      expect(studio.StudioListFoldersResultSchema.safeParse({
        ...page, entries: [{ ...page.entries[0], name }],
      }).success).toBe(false);
    }
    for (const entry of [
      { ...page.entries[0], isDir: false },
      { ...page.entries[0], isGitRepo: false },
      { ...page.entries[0], branch: "bad\nbranch" },
    ]) {
      expect(studio.StudioListFoldersResultSchema.safeParse({ ...page, entries: [entry] }).success).toBe(false);
    }
    const entries = Array.from({ length: 501 }, (_, i) => ({ name: `directory-${i}`, isDir: true, isGitRepo: false }));
    expect(studio.StudioListFoldersResultSchema.safeParse({ ...page, entries: entries.slice(0, 500) }).success).toBe(true);
    expect(studio.StudioListFoldersResultSchema.safeParse({ ...page, entries }).success).toBe(false);
    expect(studio.StudioListFoldersResultSchema.safeParse({ ...page, entries: [page.entries[0], page.entries[0]] }).success).toBe(false);
    expect(studio.StudioListFoldersResultSchema.safeParse({ ...page, truncated: false }).success).toBe(false);
  });

  it("correlates a successful page to the requested computer and directory", () => {
    expect(studio.parseStudioListFoldersResult(request, page)).toEqual(page);
    expect(studio.parseStudioListFoldersResult({ ...request, computerId: "local" }, page)).toBeNull();
    expect(studio.parseStudioListFoldersResult({ ...request, path: "work/Other" }, page)).toBeNull();
  });

  it("returns typed recoverable errors without raw messages, paths or fallback rows", () => {
    for (const code of ["offline", "ssh_auth_required", "permission_denied", "timeout", "target_changed", "invalid_cursor"]) {
      const error = { status: "error", code };
      expect(studio.parseStudioListFoldersResult(request, error)).toEqual(error);
    }
    expect(studio.parseStudioListFoldersResult(request, { status: "error", code: "EACCES" })).toBeNull();
    expect(studio.parseStudioListFoldersResult(request, { status: "error", code: "offline", message: "Internal details" })).toBeNull();
    expect(studio.parseStudioListFoldersResult(request, { status: "error", code: "timeout", entries: [] })).toBeNull();
  });

  it("accepts one exact child under the requested parent and refuses a different reply", () => {
    const create = { ...request, name: "new-folder", requestId: "req_folder_01" };
    const child = { status: "ok", computerId: "ssh:ci", path: "work/Repos/new-folder" };
    expect(studio.StudioCreateFolderRequestSchema.parse(create)).toEqual(create);
    expect(studio.StudioCreateFolderRequestSchema.safeParse({ ...create, name: "new/nested" }).success).toBe(false);
    expect(studio.StudioCreateFolderRequestSchema.safeParse({ ...create, name: "New folder" }).success).toBe(false);
    expect(studio.StudioCreateFolderRequestSchema.safeParse({ ...create, requestId: undefined }).success).toBe(false);
    expect(studio.StudioCreateFolderRequestSchema.safeParse({ ...create, path: "x".repeat(1024) }).success).toBe(false);
    expect(studio.parseStudioCreateFolderResult(create, child)).toEqual(child);
    expect(studio.parseStudioCreateFolderResult({ ...create, name: "other" }, child)).toBeNull();
    expect(studio.parseStudioCreateFolderResult({ ...create, computerId: "local" }, child)).toBeNull();
    expect(studio.parseStudioCreateFolderResult({ ...create, path: "" }, { ...child, path: "new-folder" }))
      .toEqual({ ...child, path: "new-folder" });
    expect(studio.parseStudioCreateFolderResult(create, { status: "error", code: "folder_conflict" }))
      .toEqual({ status: "error", code: "folder_conflict" });
  });
});
