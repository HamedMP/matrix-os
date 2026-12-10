import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reconcileInterruptedInstalls } from "../../../packages/gateway/src/store/community-installer.js";
import { removeInstallCheckpoint, sweepInstallCheckpointTemporaries, writeInstallCheckpoint } from "../../../packages/gateway/src/store/staging.js";

/**
 * Outcome: the owner's files outside the Store's checkpoint folders are never removed or
 * overwritten by install recovery, whatever a restored or tampered home put where those folders
 * belong.
 * Fault (ENG-764 Codex r11 P1-3): the start-up sweep and the checkpoint writers followed a
 * `checkpoints` or `checkpoint-writes` that is a symlink, so ordinary JSON files in the folder it
 * points at (`theme.json`) had "no checkpoint" and were deleted.
 */
const THEME = "{\"mode\":\"dark\"}";
const TMP = "theme.json.00000000-0000-4000-8000-000000000001.tmp";

let root: string, homePath: string, staging: string, system: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-links-"));
  homePath = join(root, "home");
  staging = join(homePath, "data/store-staging");
  system = join(homePath, "system");
  await mkdir(staging, { recursive: true });
  await mkdir(system, { recursive: true });
  // The owner's files: a JSON object, a file that is not JSON, and one named like a crash's leftover.
  await writeFile(join(system, "theme.json"), THEME);
  await writeFile(join(system, "notes.json"), "not json");
  await writeFile(join(system, TMP), "{");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const ownerFiles = async () => (await readdir(system)).sort();
const ALL = ["notes.json", TMP, "theme.json"].sort();
const CHECKPOINT = { slug: "theme", listingId: "abc123:theme", startedAt: "2026-12-08T00:00:00.000Z", replacing: false, previousGrant: null, previousRecord: null, trash: null };

describe("a checkpoint folder that is a symlink", () => {
  it("is not swept: a linked checkpoint-writes with no checkpoint folder loses nothing", async () => {
    await symlink(system, join(staging, "checkpoint-writes"));

    await expect(sweepInstallCheckpointTemporaries(homePath)).rejects.toMatchObject({ code: "unavailable" });

    expect(await ownerFiles()).toEqual(ALL);
  });

  it("is not swept: a linked checkpoints folder keeps what looks like a crash's leftover", async () => {
    await symlink(system, join(staging, "checkpoints"));

    await expect(sweepInstallCheckpointTemporaries(homePath)).rejects.toMatchObject({ code: "unavailable" });

    expect(await ownerFiles()).toEqual(ALL);
  });

  it("is not recovered from: the start's recovery removes no file it finds through the link", async () => {
    await symlink(system, join(staging, "checkpoints"));

    await expect(reconcileInterruptedInstalls(homePath, { committed: null })).rejects.toMatchObject({ code: "unavailable" });

    expect(await ownerFiles()).toEqual(ALL);
  });

  it("is not written to or removed from by an install of an app with a matching name", async () => {
    await symlink(system, join(staging, "checkpoints"));

    await expect(writeInstallCheckpoint(homePath, CHECKPOINT)).rejects.toMatchObject({ code: "unavailable" });
    await expect(removeInstallCheckpoint(homePath, "theme")).rejects.toMatchObject({ code: "unavailable" });

    expect(await ownerFiles()).toEqual(ALL);
    expect(await readFile(join(system, "theme.json"), "utf8")).toBe(THEME);
  });

  it("is refused one level up as well: a linked store-staging folder is not swept", async () => {
    await rm(staging, { recursive: true });
    await mkdir(join(root, "elsewhere/checkpoint-writes"), { recursive: true });
    await writeFile(join(root, "elsewhere/checkpoint-writes/theme.json"), THEME);
    await symlink(join(root, "elsewhere"), staging);

    await expect(sweepInstallCheckpointTemporaries(homePath)).rejects.toMatchObject({ code: "unavailable" });

    expect(await readdir(join(root, "elsewhere/checkpoint-writes"))).toEqual(["theme.json"]);
  });
});

describe("real checkpoint folders", () => {
  it("still lose a crash's leftovers and keep a symlinked entry's target", async () => {
    await mkdir(join(staging, "checkpoints"));
    await mkdir(join(staging, "checkpoint-writes"));
    await writeFile(join(staging, "checkpoints", TMP), "{");
    // An entry that is itself a link: the entry goes, the file it points at stays.
    await symlink(join(system, "theme.json"), join(staging, "checkpoint-writes/theme.json"));

    await sweepInstallCheckpointTemporaries(homePath);

    expect(await readdir(join(staging, "checkpoints"))).toEqual([]);
    expect(await readdir(join(staging, "checkpoint-writes"))).toEqual([]);
    expect(await ownerFiles()).toEqual(ALL);
  });
});
