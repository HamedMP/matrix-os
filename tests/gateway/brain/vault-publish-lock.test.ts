import { appendFile, lstat, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerFileLockLocation } from "@matrix-os/contracts/owner-file-lock";
import { assertInsideVault, readVaultFile } from "../../../packages/gateway/src/brain/path-policy.js";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";
import { withOwnerFileMutation } from "../../../packages/gateway/src/owner-file-mutations.js";
import { observeLocalFile, replaceIfUnchanged } from "../../../packages/sync-client/src/daemon/local-replace.js";

const publish = vi.hoisted(() => ({
  beforeLock: undefined as ((absolutePath: string) => Promise<void>) | undefined,
  enteringQueue: undefined as (() => void) | undefined,
}));
vi.mock("../../../packages/gateway/src/owner-file-mutations.js", async (load) => {
  const actual = await load<typeof import("../../../packages/gateway/src/owner-file-mutations.js")>();
  return {
    ...actual,
    withOwnerFileMutation: (home: string, operation: () => Promise<unknown>) => {
      publish.enteringQueue?.();
      return actual.withOwnerFileMutation(home, operation);
    },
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
    publish.enteringQueue = undefined;
    await rm(home, { recursive: true, force: true });
  });

  function mutate(service: VaultService, operation: "save" | "rename") {
    return operation === "save"
      ? service.write({ path: original, baseEtag, content: "stale draft" })
      : service.move(original, destination, baseEtag);
  }

  it("waits for the Files mutation guard before recreating a directory for a queued save", async () => {
    let writing: Promise<unknown>;
    await withOwnerFileMutation(home, async () => {
      await rename(dirname(from), join(home, "brain", "Moved Inbox"));
      const queued = new Promise<void>(resolve => { publish.enteringQueue = resolve; });
      writing = vault.write({ path: original, content: "stale capture", baseEtag: null }, async () => false)
        .then(() => null, (error: unknown) => error);
      await queued;
      await expect(lstat(dirname(from))).rejects.toMatchObject({ code: "ENOENT" });
    });
    expect(await writing!).toMatchObject({ code: "conflict" });
    await expect(lstat(dirname(from))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("records the move while the original still exists and leaves a published note in place if settlement fails", async () => {
    const identity = await lstat(from, { bigint: true });
    const settle = vi.fn(async () => {
      expect(await readFile(to, "utf8")).toBe("initial");
      await writeFile(from, "owner replacement", { flag: "wx" });
      throw new Error("metadata offline");
    });
    const prepareMove = vi.fn(async () => {
      expect(await readFile(from, "utf8")).toBe("initial");
      await expect(lstat(to)).rejects.toMatchObject({ code: "ENOENT" });
      return { kind: "tracked" as const, commit: vi.fn(), settle };
    });

    await expect(new VaultService({ homePath: home, prepareMove }).move(original, destination, baseEtag))
      .rejects.toThrow("metadata offline");
    const locks = [from, to].sort().map(absolutePath => ({ absolutePath, lock: expect.objectContaining({ assertHeld: expect.any(Function) }) }));
    expect(prepareMove).toHaveBeenCalledWith({
      from: `brain/${original}`, to: `brain/${destination}`,
      identity: { dev: String(identity.dev), ino: String(identity.ino), birthtimeNs: String(identity.birthtimeNs), kind: "file" },
    }, locks);
    expect(settle).toHaveBeenCalledWith({ from: `brain/${original}`, to: `brain/${destination}`, outcome: "published" }, locks);
    expect(await readFile(from, "utf8")).toBe("owner replacement");
    expect(await readFile(to, "utf8")).toBe("initial");
  });

  it.each(["source", "destination"])("preserves a %s replacement between intent preparation and the rename", async (location) => {
    const settle = vi.fn();
    const aside = join(home, "previous.md");
    const prepareMove = vi.fn(async () => ({ kind: "tracked" as const, settle, commit: vi.fn() }));
    const service = new VaultService({ homePath: home, prepareMove, async checkInsideVault(ownerHome, absolute, handle) {
      await assertInsideVault(ownerHome, absolute, handle);
      if (handle || absolute !== to) return;
      if (location === "source") await rename(from, aside);
      await writeFile(location === "source" ? from : to, "replacement", { flag: "wx" });
    } });
    await expect(service.move(original, destination, baseEtag)).rejects.toMatchObject({ code: "conflict" });
    expect(prepareMove).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
    expect(await readFile(location === "source" ? from : to, "utf8")).toBe("replacement");
    expect(await readFile(location === "source" ? aside : from, "utf8")).toBe("initial");
  });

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
