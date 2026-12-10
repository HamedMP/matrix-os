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

/**
 * Outcome: on a home whose checkpoint folder is a link, a running gateway takes no update back:
 * the app the owner sees stays where it is and nothing moves to Trash, until the link is gone.
 * Fault (ENG-764 Codex r12 P1-1): the background decision of one app's checkpoint read it by
 * path, so with a real `checkpoints` and a linked `checkpoint-writes` it moved the new app to
 * Trash and put the old state back, and only then failed on the link when it removed the checkpoint.
 */
describe("a pending update on a home with a linked checkpoint folder", () => {
  const V2 = "22222222-2222-4333-8444-555555555555";
  const PENDING = {
    slug: "garden", listingId: "abc123:garden", startedAt: "2026-12-08T00:00:00.000Z", replacing: true, previousGrant: null, previousRecord: null, trash: null,
    commit: { token: "11111111-2222-4333-8444-555555555555", versionId: V2 },
  };
  const neverCommitted = async () => false;
  async function publishedUpdate(): Promise<void> {
    await mkdir(join(homePath, "apps/garden"), { recursive: true });
    await writeFile(join(homePath, "apps/garden/matrix.json"), JSON.stringify({ name: "Garden", slug: "garden", version: "1.1.0", installed_from: { store: { listingId: "abc123:garden", versionId: V2, version: "1.1.0" } } }));
    await writeFile(join(homePath, "apps/garden/index.html"), "<html>v2</html>");
  }
  const homeEntries = async () => (await readdir(homePath)).sort();

  it("is not taken back while checkpoint-writes is a link: the app stays and nothing goes to Trash", async () => {
    await publishedUpdate();
    await mkdir(join(staging, "checkpoints"));
    await writeFile(join(staging, "checkpoints/garden.json"), JSON.stringify(PENDING));
    await symlink(system, join(staging, "checkpoint-writes"));

    await expect(reconcileInterruptedInstalls(homePath, { committed: neverCommitted, onlyAwaitingCommit: "garden" })).rejects.toMatchObject({ code: "unavailable" });

    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
    expect(await homeEntries()).toEqual(["apps", "data", "system"]);
    expect(await readdir(join(staging, "checkpoints"))).toEqual(["garden.json"]);
    expect(await ownerFiles()).toEqual(ALL);
  });

  it("is not taken back from a checkpoint read through a linked checkpoints folder", async () => {
    await publishedUpdate();
    await mkdir(join(root, "elsewhere"));
    await writeFile(join(root, "elsewhere/garden.json"), JSON.stringify(PENDING));
    await symlink(join(root, "elsewhere"), join(staging, "checkpoints"));

    await expect(reconcileInterruptedInstalls(homePath, { committed: neverCommitted, onlyAwaitingCommit: "garden" })).rejects.toMatchObject({ code: "unavailable" });

    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
    expect(await homeEntries()).toEqual(["apps", "data", "system"]);
    expect(await readdir(join(root, "elsewhere"))).toEqual(["garden.json"]);
  });

  it("is still taken back on real folders when the database says it never committed", async () => {
    await publishedUpdate();
    await mkdir(join(staging, "checkpoints"));
    await writeFile(join(staging, "checkpoints/garden.json"), JSON.stringify(PENDING));

    const result = await reconcileInterruptedInstalls(homePath, { committed: neverCommitted, onlyAwaitingCommit: "garden" });

    expect(result).toEqual({ restored: [], cleared: ["garden"], pending: [] });
    expect(await readdir(join(homePath, "apps"))).toEqual([]);
    expect(await readdir(join(staging, "checkpoints"))).toEqual([]);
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
