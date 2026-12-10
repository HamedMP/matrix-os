import { mkdir, mkdtemp, readdir as listNames, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Outcome: a gateway whose checkpoint folders grew very large (a crash loop, a full disk's
 * leftovers) still starts its install recovery promptly and with bounded memory.
 * Fault: the start-up sweep and the checkpoint reader ask for every name in the folder at once
 * (`readdir`), and only then apply their caps.
 */
const wholeDirectoryReads = vi.hoisted(() => [] as string[]);
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: ((...args: Parameters<typeof actual.readdir>) => {
      wholeDirectoryReads.push(String(args[0]));
      return (actual.readdir as (...a: unknown[]) => unknown)(...args);
    }) as typeof actual.readdir,
  };
});

const { readInstallCheckpoints, sweepInstallCheckpointTemporaries } = await import("../../../packages/gateway/src/store/staging.js");

const TMP = (slug: string, n: number) => `${slug}.json.00000000-0000-4000-8000-${String(n).padStart(12, "0")}.tmp`;
const CHECKPOINT = (slug: string) => JSON.stringify({ slug, listingId: `abc123:${slug}`, startedAt: "2026-12-08T00:00:00.000Z", replacing: false, previousGrant: null, previousRecord: null, trash: null });

let root: string, homePath: string, checkpoints: string, writes: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-sweep-"));
  homePath = join(root, "home");
  checkpoints = join(homePath, "data/store-staging/checkpoints");
  writes = join(homePath, "data/store-staging/checkpoint-writes");
  await mkdir(checkpoints, { recursive: true });
  await mkdir(writes, { recursive: true });
  wholeDirectoryReads.length = 0;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("Matrix Store checkpoint sweep", () => {
  it("clears a crash's leftovers without reading a whole checkpoint folder into memory", async () => {
    await writeFile(join(checkpoints, "garden.json"), CHECKPOINT("garden"));
    await writeFile(join(checkpoints, TMP("garden", 1)), "{");
    // What the install wrote, kept beside its checkpoint; and one whose checkpoint is gone.
    await writeFile(join(writes, "garden.json"), "{}");
    await writeFile(join(writes, "orphan.json"), "{}");
    await writeFile(join(writes, TMP("orphan", 2)), "{");

    await sweepInstallCheckpointTemporaries(homePath);

    expect(wholeDirectoryReads).toEqual([]);
    expect(await listNames(checkpoints)).toEqual(["garden.json"]);
    expect(await listNames(writes)).toEqual(["garden.json"]);
  });

  it("reads the saved checkpoints without reading the whole folder into memory", async () => {
    await writeFile(join(checkpoints, "notes.json"), CHECKPOINT("notes"));
    await writeFile(join(checkpoints, "garden.json"), CHECKPOINT("garden"));
    wholeDirectoryReads.length = 0;

    const saved = await readInstallCheckpoints(homePath);

    expect(wholeDirectoryReads).toEqual([]);
    expect(saved.map(entry => entry.slug)).toEqual(["garden", "notes"]);
  });

  it("looks at a bounded number of entries in one run", async () => {
    // 520 leftovers: one run removes the first 500 it is handed and leaves the rest for the next.
    await Promise.all(Array.from({ length: 520 }, (_, n) => writeFile(join(checkpoints, TMP("garden", n)), "{")));

    await sweepInstallCheckpointTemporaries(homePath);

    expect(await listNames(checkpoints)).toHaveLength(20);
  });
});
