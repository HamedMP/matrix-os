import { unavailableFiles } from "@mos/client";
import { ComputerId, type FileEntry } from "@mos/contracts";
import { it, expect, vi } from "vite-plus/test";

import { filesOn } from "./computer";
import { crumbsFor, locatedPath, parentOf, plainPath } from "./paths";

it("keeps identical remote paths distinct in drafts, listings and navigation and rejects cross-computer moves", async () => {
  const id = ComputerId.parse("cmp_build");
  const home = locatedPath(id, "~");
  const path = locatedPath(id, "~/data");
  const other = locatedPath(ComputerId.parse("cmp_other"), "~/data");
  const file: FileEntry = { path: "~/data", name: "data", kind: "file", modifiedAt: new Date().toISOString(), size: 3 };
  const stat = vi.fn(async () => ({ ok: true, value: file }) as const);
  const transfer = vi.fn(unavailableFiles.transfer);
  const writeText = vi.fn(unavailableFiles.writeText);
  const port = filesOn({ ...unavailableFiles, stat, transfer, writeText }, id);
  expect(await port.stat({ path })).toMatchObject({ ok: true, value: { path } });
  expect(stat).toHaveBeenCalledWith({ computerId: id, path: "~/data" });
  expect(plainPath(path)).toEqual(plainPath(other));
  expect(crumbsFor(path).map((crumb) => crumb.path)).toEqual([home, path]);
  expect(parentOf(home)).toBeNull();
  expect(parentOf(path)).toBe(home);
  await port.writeText({ path, expected: { mtimeMs: 0, size: 3 }, text: "new" });
  expect(writeText).toHaveBeenCalledWith(expect.objectContaining({ computerId: id, path: "~/data" }));
  expect(await port.transfer({ paths: [other], folder: home, mode: "move" })).toEqual({
    ok: false,
    error: "not-allowed",
  });
  expect(transfer).not.toHaveBeenCalled();
});
