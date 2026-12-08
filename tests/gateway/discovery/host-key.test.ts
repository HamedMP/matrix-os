import { mkdtemp, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadOrCreateDiscoveryHostKey } from "../../../packages/gateway/src/discovery/host-key.js";

describe("discovery host key", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "disc-key-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it("creates one key under concurrent first starts and leaves no temp files", async () => {
    const keys = await Promise.all([0, 1, 2, 3, 4].map(() => loadOrCreateDiscoveryHostKey(home)));
    const hmacs = new Set(keys.map((k) => k.emailHmac("a@acme.example")));
    expect(hmacs.size).toBe(1);
    expect((await readdir(join(home, "data/discovery"))).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("recovers from a partial key left by an interrupted write instead of failing forever", async () => {
    await mkdir(join(home, "data/discovery"), { recursive: true });
    await writeFile(join(home, "data/discovery/.host-key"), "abc", { mode: 0o600 });
    const key = await loadOrCreateDiscoveryHostKey(home);
    expect(key.decrypt(key.encrypt("x@acme.example"))).toBe("x@acme.example");
    expect((await loadOrCreateDiscoveryHostKey(home)).emailHmac("x")).toBe(key.emailHmac("x"));
    expect((await readdir(join(home, "data/discovery"))).some((f) => f.startsWith(".host-key.malformed-"))).toBe(true);
  });
});
