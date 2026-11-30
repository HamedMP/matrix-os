import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SheetProposeEditsReplySchema } from "../../../packages/contracts/src/office-documents";
import { ownerFileLockLocation } from "../../../packages/contracts/src/owner-file-lock";
import { createOfficeHarness, json, type OfficeHarness } from "./helpers";

/**
 * The sync daemon and the home mirror hold a per-file lock while they check
 * and replace a synced file. An office save publishes only under that lock, so
 * a synced copy landing between the save's check and its rename is never
 * overwritten silently (issue #3735).
 */

let h: OfficeHarness | null = null;
afterEach(async () => { await h?.cleanup(); h = null; });

const EDITS = { author: "Matrix Agent", label: "Raise costs", edits: [{ op: "setCell", sheet: "Assumptions", cell: "B5", value: 20000 }] };

async function holdLock(home: string, target: string) {
  const { lockDir, lockPath } = await ownerFileLockLocation(home, target);
  await mkdir(lockDir, { recursive: true });
  await writeFile(lockPath, JSON.stringify({ pid: process.ppid, token: "sync", at: Date.now() }));
  return lockPath;
}

describe("office saves and the owner file lock", () => {
  // Fault detected: the save renames over the file while the sync side holds the lock and is replacing it.
  it("answers busy and leaves the file alone while another process holds the file lock", async () => {
    h = await createOfficeHarness();
    const path = await h.copyFixture("model.xlsx");
    const before = await h.bytes(path);
    await holdLock(h.home, join(h.home, path));

    const response = await h.post("/sheets/propose-edits", { path, ...EDITS });

    expect(response.status).toBe(503);
    expect(await json(response)).toMatchObject({ error: "busy" });
    expect(await h.bytes(path)).toEqual(before);
  }, 20_000);

  it("waits for a lock released meanwhile and then saves", async () => {
    h = await createOfficeHarness();
    const path = await h.copyFixture("model.xlsx");
    const lockPath = await holdLock(h.home, join(h.home, path));
    setTimeout(() => { void rm(lockPath, { force: true }); }, 300);

    const response = await h.post("/sheets/propose-edits", { path, ...EDITS });

    expect(response.status).toBe(200);
    SheetProposeEditsReplySchema.parse(await json(response));
  }, 20_000);
});
