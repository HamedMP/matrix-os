import { mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DISCOVERY_HOST_KEY_PATH, loadOrCreateDiscoveryHostKey } from "../../../packages/gateway/src/discovery/host-key.js";
import { isDeniedFileApiMutationPath, isDeniedFileApiPath, isLexicallyDeniedFileApiPath, resolveExistingFileApiPath, resolveWritableFileApiPath } from "../../../packages/gateway/src/path-security.js";
import { isHomeMirrorIgnored, parseOwnerSyncIgnore, shouldPruneHomeMirrorPath } from "../../../packages/gateway/src/sync/home-mirror-ignore.js";

const KEY_DIR = dirname(DISCOVERY_HOST_KEY_PATH);

describe("discovery host key", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "disc-key-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it("creates one key under concurrent first starts and leaves no temp files", async () => {
    const keys = await Promise.all([0, 1, 2, 3, 4].map(() => loadOrCreateDiscoveryHostKey(home)));
    const hmacs = new Set(keys.map((k) => k.emailHmac("a@acme.example")));
    expect(hmacs.size).toBe(1);
    expect(await readdir(join(home, KEY_DIR))).toEqual(["host-key"]);
  });

  it("fails closed on a malformed key and never replaces it", async () => {
    await mkdir(join(home, KEY_DIR), { recursive: true });
    await writeFile(join(home, DISCOVERY_HOST_KEY_PATH), "abc", { mode: 0o600 });
    await expect(loadOrCreateDiscoveryHostKey(home)).rejects.toThrow(/malformed/);
    expect(await readdir(join(home, KEY_DIR))).toEqual(["host-key"]);
  });

  it("keeps the key out of the file API: no read, no write, no move of its folder", async () => {
    await loadOrCreateDiscoveryHostKey(home);
    for (const path of [DISCOVERY_HOST_KEY_PATH, KEY_DIR, `${KEY_DIR}/host-key.abc.tmp`]) {
      expect(isDeniedFileApiPath(home, path)).toBe(true);
      expect(isLexicallyDeniedFileApiPath(home, path)).toBe(true);
      expect(resolveExistingFileApiPath(home, path)).toBeNull();
      expect(resolveWritableFileApiPath(home, path)).toBeNull();
    }
    // A recursive move or delete of a parent would carry the key with it.
    expect(isDeniedFileApiMutationPath(home, "data/discovery")).toBe(true);
    expect(isDeniedFileApiPath(home, "data/discovery/notes.md")).toBe(false);
  });

  it("never mirrors the key off the host, whatever the owner's sync rules say", () => {
    const everything = parseOwnerSyncIgnore("!**");
    for (const path of [DISCOVERY_HOST_KEY_PATH, KEY_DIR, `${KEY_DIR}/host-key.abc.tmp`]) {
      expect(isHomeMirrorIgnored(path, undefined, everything)).toBe(true);
      expect(shouldPruneHomeMirrorPath(path, undefined, everything)).toBe(true);
    }
    expect(isHomeMirrorIgnored("data/discovery/notes.md", undefined, everything)).toBe(false);
  });
});
