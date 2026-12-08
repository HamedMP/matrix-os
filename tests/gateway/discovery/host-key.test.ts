import { mkdtemp, readFile, readdir, rm, writeFile, mkdir, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DISCOVERY_HOST_KEY_PATH, hostKeyFromBytes, loadOrCreateDiscoveryHostKey } from "../../../packages/gateway/src/discovery/host-key.js";
import { isDeniedFileApiMutationPath, isDeniedFileApiPath, isLexicallyDeniedFileApiPath, resolveExistingFileApiPath, resolveWritableFileApiPath } from "../../../packages/gateway/src/path-security.js";
import { isHomeMirrorIgnored, parseOwnerSyncIgnore, shouldPruneHomeMirrorPath } from "../../../packages/gateway/src/sync/home-mirror-ignore.js";

const KEY_DIR = dirname(DISCOVERY_HOST_KEY_PATH);
const LEGACY_KEY = "data/discovery/.host-key";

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

  it("sweeps only stale regular files matching the host-key temp format, even when the key already exists", async () => {
    const original = await loadOrCreateDiscoveryHostKey(home);
    const directory = join(home, KEY_DIR);
    const stale = "host-key.000000000001.tmp";
    const fresh = "host-key.000000000002.tmp";
    const link = "host-key.000000000003.tmp";
    const subdir = "host-key.000000000004.tmp";
    const other = "host-key.manual.tmp";
    const outside = join(home, "keep-me");
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    for (const name of [stale, fresh, other]) await writeFile(join(directory, name), "temp");
    await writeFile(outside, "keep");
    await mkdir(join(directory, subdir));
    await symlink(outside, join(directory, link));
    for (const path of [join(directory, stale), join(directory, other), join(directory, subdir), outside]) await utimes(path, old, old);

    const loaded = await loadOrCreateDiscoveryHostKey(home);
    expect(loaded.emailHmac("a@acme.example")).toBe(original.emailHmac("a@acme.example"));
    expect((await readdir(directory)).sort()).toEqual(["host-key", fresh, link, subdir, other]);
    expect(await readFile(outside, "utf8")).toBe("keep");
  });

  it("fails closed on a malformed key and never replaces it", async () => {
    await mkdir(join(home, KEY_DIR), { recursive: true });
    await writeFile(join(home, DISCOVERY_HOST_KEY_PATH), "abc", { mode: 0o600 });
    await expect(loadOrCreateDiscoveryHostKey(home)).rejects.toThrow(/malformed/);
    expect(await readdir(join(home, KEY_DIR))).toEqual(["host-key"]);
  });

  it("migrates the same legacy key for concurrent starters and preserves existing email ciphertext", async () => {
    const bytes = Buffer.alloc(32, 7);
    const old = hostKeyFromBytes(bytes);
    const email = "respondent@acme.example";
    const ciphertext = old.encrypt(email);
    await mkdir(join(home, dirname(LEGACY_KEY)), { recursive: true });
    await writeFile(join(home, LEGACY_KEY), bytes.toString("hex"), { mode: 0o600 });
    const keys = await Promise.all(Array.from({ length: 5 }, () => loadOrCreateDiscoveryHostKey(home)));
    for (const key of keys) {
      expect(key.emailHmac(email)).toBe(old.emailHmac(email));
      expect(key.decrypt(ciphertext)).toBe(email);
    }
    expect(await readFile(join(home, DISCOVERY_HOST_KEY_PATH), "utf8")).toBe(bytes.toString("hex"));
    await expect(readFile(join(home, LEGACY_KEY))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(join(home, KEY_DIR))).toEqual(["host-key"]);
  });

  it("fails closed on a malformed legacy key without publishing a replacement", async () => {
    await mkdir(join(home, dirname(LEGACY_KEY)), { recursive: true });
    await writeFile(join(home, LEGACY_KEY), "abc", { mode: 0o600 });
    await expect(loadOrCreateDiscoveryHostKey(home)).rejects.toThrow(/malformed/);
    expect(await readFile(join(home, LEGACY_KEY), "utf8")).toBe("abc");
    await expect(readFile(join(home, DISCOVERY_HOST_KEY_PATH))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("denies file access and home mirroring for the legacy key and its temp files", async () => {
    await mkdir(join(home, dirname(LEGACY_KEY)), { recursive: true });
    const everything = parseOwnerSyncIgnore("!**");
    for (const path of [LEGACY_KEY, `${LEGACY_KEY}.abc.tmp`]) {
      await writeFile(join(home, path), "test key", { mode: 0o600 });
      expect(isLexicallyDeniedFileApiPath(home, path)).toBe(true);
      expect(resolveExistingFileApiPath(home, path)).toBeNull();
      expect(resolveWritableFileApiPath(home, path)).toBeNull();
      expect(isHomeMirrorIgnored(path, undefined, everything)).toBe(true);
      expect(shouldPruneHomeMirrorPath(path, undefined, everything)).toBe(true);
    }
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
