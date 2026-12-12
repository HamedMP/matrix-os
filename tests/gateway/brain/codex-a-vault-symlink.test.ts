import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as policy from "../../../packages/gateway/src/brain/path-policy.js";
import { VaultWatcher } from "../../../packages/gateway/src/brain/indexer/watcher.js";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";

async function waitFor(check: () => boolean, ms: number) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
  return check();
}

describe("Codex P1-3: vault I/O re-checks the opened file", () => {
  let home: string;
  let outside: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "brain-link-"));
    outside = await mkdtemp(join(tmpdir(), "brain-outside-"));
    await mkdir(join(home, "brain/Inbox"), { recursive: true });
    await writeFile(join(outside, "secret.md"), "outside secret");
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("never follows a link at the leaf when reading", async () => {
    // The state a swap leaves behind after the path check passed: the note name is now a link.
    await symlink(join(outside, "secret.md"), join(home, "brain/Inbox/Note.md"));
    await expect(policy.readVaultFile(home, join(home, "brain/Inbox/Note.md"), 1024)).rejects.toMatchObject({ code: "invalid" });
  });

  it("refuses a read through a folder that was swapped for a link", async () => {
    await rm(join(home, "brain/Inbox"), { recursive: true });
    await symlink(outside, join(home, "brain/Inbox"));
    await expect(policy.readVaultFile(home, join(home, "brain/Inbox/secret.md"), 1024)).rejects.toMatchObject({ code: "invalid" });
  });

  it("reads through the handle, bounded, and reports missing and oversized files", async () => {
    await writeFile(join(home, "brain/Inbox/Ok.md"), "hello");
    const read = await policy.readVaultFile(home, join(home, "brain/Inbox/Ok.md"), 1024);
    expect(read?.bytes?.toString("utf8")).toBe("hello");
    expect(await policy.readVaultFile(home, join(home, "brain/Inbox/Missing.md"), 1024)).toBeNull();
    const big = await policy.readVaultFile(home, join(home, "brain/Inbox/Ok.md"), 3);
    expect(big?.bytes).toBeNull();
    expect(big?.info.size).toBe(5);
  });

  it("refuses to create a save temp through a swapped folder, leaving nothing outside", async () => {
    await rm(join(home, "brain/Inbox"), { recursive: true });
    await symlink(outside, join(home, "brain/Inbox"));
    await expect(policy.createVaultTemp(home, join(home, "brain/Inbox/.123e4567-e89b-42d3-a456-426614174000.tmp"))).rejects.toMatchObject({ code: "invalid" });
    expect((await readdir(outside)).sort()).toEqual(["secret.md"]);
  });

  it("does not rename a save into a folder swapped for a link during the save", async () => {
    const vault = new VaultService({ homePath: home });
    await vault.write({ path: "Inbox/Seed.md", content: "seed", baseEtag: null });
    // Swap the folder at the moment the save's checks have passed: when its index hook of an
    // earlier write would run is too late, so the swap is driven from the pre-rename check itself.
    const real = policy.assertInsideVault;
    let swapped = false;
    const checked = async (...args: Parameters<typeof real>) => {
      await real(...args);
      if (!swapped && args[2] === undefined) {
        swapped = true;
        await rename(join(home, "brain/Inbox"), join(home, "brain/Inbox-real"));
        await symlink(outside, join(home, "brain/Inbox"));
      }
    };
    const racing = new VaultService({ homePath: home, checkInsideVault: checked });
    await expect(racing.write({ path: "Inbox/New.md", content: "must stay inside", baseEtag: null })).rejects.toMatchObject({ code: "invalid" });
    expect(swapped).toBe(true);
    expect((await readdir(outside)).sort()).toEqual(["secret.md"]);
    expect(await readFile(join(outside, "secret.md"), "utf8")).toBe("outside secret");
  });

  it("still saves, reads and moves notes normally", async () => {
    const vault = new VaultService({ homePath: home });
    const saved = await vault.write({ path: "Inbox/A.md", content: "one", baseEtag: null });
    expect((await vault.read("Inbox/A.md")).content).toBe("one");
    await vault.move("Inbox/A.md", "Projects/B.md", saved.etag);
    expect((await vault.read("Projects/B.md")).content).toBe("one");
    expect((await readdir(join(home, "brain/Inbox"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("Codex P1-3: the watcher does not follow links", () => {
  let root: string;
  let outside: string;
  let watcher: VaultWatcher | null = null;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "brain-watch-"));
    outside = await mkdtemp(join(tmpdir(), "brain-outside-"));
    await mkdir(join(root, "Inbox"));
    await symlink(outside, join(root, "Linked"));
  });
  afterEach(async () => {
    await watcher?.close();
    watcher = null;
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("reports nothing for files behind a linked folder", async () => {
    const seen: string[] = [];
    let rescans = 0;
    watcher = new VaultWatcher({ root, onPaths: async (paths) => { seen.push(...paths); }, onRescan: async () => { rescans++; } });
    watcher.start();
    await waitFor(() => rescans > 0, 5_000);
    await writeFile(join(outside, "leak.md"), "x");
    await writeFile(join(root, "Inbox/real.md"), "x");
    expect(await waitFor(() => seen.includes("Inbox/real.md"), 5_000)).toBe(true);
    await new Promise((done) => setTimeout(done, 400));
    expect(seen).toEqual(["Inbox/real.md"]);
  });
});
