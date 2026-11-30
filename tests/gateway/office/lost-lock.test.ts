import { readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownerFileLockLocation } from "../../../packages/contracts/src/owner-file-lock";
import { createOfficeHarness, json, type OfficeHarness } from "./helpers";

// An office save holding the owner file lock must not publish once another
// writer has taken that lock over: the other writer may already have
// published, and this save's version check is no longer protected.
const steal = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../../packages/gateway/src/owner-file-mutations", async importOriginal => {
  const original = await importOriginal<typeof import("../../../packages/gateway/src/owner-file-mutations")>();
  return {
    ...original,
    withOwnerFilePublishLock: ((homePath, absolutePath, operation, options) =>
      original.withOwnerFilePublishLock(homePath, absolutePath, async lock => {
        if (steal.enabled) {
          const { lockPath } = await ownerFileLockLocation(homePath, absolutePath);
          await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "another-writer", at: Date.now() }));
        }
        return operation(lock);
      }, options)) as typeof original.withOwnerFilePublishLock,
  };
});

let h: OfficeHarness | null = null;
afterEach(async () => {
  steal.enabled = false;
  await h?.cleanup();
  h = null;
});

const EDITS = { author: "Matrix Agent", label: "Raise costs", edits: [{ op: "setCell", sheet: "Assumptions", cell: "B5", value: 20000 }] };

describe("office saves that lose the owner file lock", () => {
  it("does not replace the file, leaves no temp file and answers busy", async () => {
    h = await createOfficeHarness();
    const path = await h.copyFixture("model.xlsx");
    const before = await h.bytes(path);
    steal.enabled = true;

    const response = await h.post("/sheets/propose-edits", { path, ...EDITS });

    expect(response.status).toBe(503);
    expect(await json(response)).toMatchObject({ error: "busy" });
    expect(await h.bytes(path)).toEqual(before);
    expect((await readdir(dirname(join(h.home, path)))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
