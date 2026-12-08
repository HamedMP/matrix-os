import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerFileLockLocation } from "@matrix-os/contracts/owner-file-lock";
import { assertInsideVault, readVaultFile } from "../../../packages/gateway/src/brain/path-policy.js";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";
import { observeLocalFile, replaceIfUnchanged } from "../../../packages/sync-client/src/daemon/local-replace.js";

const publish = vi.hoisted(() => ({ beforeLock: undefined as ((absolutePath: string) => Promise<void>) | undefined }));
vi.mock("../../../packages/gateway/src/owner-file-mutations.js", async (load) => {
  const actual = await load<typeof import("../../../packages/gateway/src/owner-file-mutations.js")>();
  return {
    ...actual,
    withOwnerFilePublishLock: (async (home, path, operation, options) => {
      await publish.beforeLock?.(path);
      return actual.withOwnerFilePublishLock(home, path, operation, options);
    }) as typeof actual.withOwnerFilePublishLock,
  };
});

describe("Brain note publication and sync", () => {
  const original = "Inbox/Draft.md";
  const destination = "Inbox/Renamed.md";
  let home: string;
  let from: string;
  let to: string;
  let vault: VaultService;
  let baseEtag: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "brain-publish-lock-"));
    from = join(home, "brain", original);
    to = join(home, "brain", destination);
    vault = new VaultService({ homePath: home });
    baseEtag = (await vault.write({ path: original, baseEtag: null, content: "initial" })).etag;
  });

  afterEach(async () => {
    publish.beforeLock = undefined;
    await rm(home, { recursive: true, force: true });
  });

  function mutate(service: VaultService, operation: "save" | "rename") {
    return operation === "save"
      ? service.write({ path: original, baseEtag, content: "stale draft" })
      : service.move(original, destination, baseEtag);
  }

  it.each([12, 13])("reads through EOF or refuses the whole growing note at the %i-byte limit", async (limit) => {
    const file = await readVaultFile(home, from, limit, async (...args) => {
      await assertInsideVault(...args);
      await appendFile(from, " added");
    });
    expect(file).not.toBeNull();
    expect(file!.bytes?.toString("utf8") ?? null).toBe(limit === 13 ? "initial added" : null);
  });

  it.each(["save", "rename"] as const)("keeps the newer note when sync advances the base before %s takes the lock", async (operation) => {
    const staged = join(home, "sync-stage");
    await writeFile(staged, "newer synced copy");
    const expected = await observeLocalFile(from);
    expect(expected).not.toBeNull();
    const advance = vi.fn(async (path: string) => {
      if (path === from) expect(await replaceIfUnchanged(home, from, staged, expected)).toBe(true);
    });
    publish.beforeLock = advance;

    await expect(mutate(vault, operation)).rejects.toMatchObject({ code: "conflict", current: { content: "newer synced copy" } });
    expect(advance).toHaveBeenCalledWith(from);
    expect(await readFile(from, "utf8")).toBe("newer synced copy");
    await expect(readFile(to, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["save", "rename"] as const)("refuses to publish a %s after the final path check loses the lock", async (operation) => {
    const { lockPath } = await ownerFileLockLocation(home, from);
    const takeover = JSON.stringify({ pid: process.ppid, token: "sync-writer", at: Date.now() });
    let readCurrent = false;
    const racingVault = new VaultService({ homePath: home, async checkInsideVault(ownerHome, absolute, handle) {
      await assertInsideVault(ownerHome, absolute, handle);
      if (handle && absolute === from) readCurrent = true;
      if (readCurrent && !handle && absolute === (operation === "save" ? from : to)) {
        await writeFile(lockPath, takeover);
      }
    } });

    await expect(mutate(racingVault, operation)).rejects.toMatchObject({ name: "OwnerFileLockLostError" });
    expect(await readFile(lockPath, "utf8")).toBe(takeover);
    expect(await readFile(from, "utf8")).toBe("initial");
    await expect(readFile(to, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readdir(dirname(from))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});
