import { chmod, mkdir, mkdtemp, opendir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileInterruptedInstalls } from "../../../packages/gateway/src/store/community-installer.js";
import { readInstallCheckpoints } from "../../../packages/gateway/src/store/staging.js";

/**
 * Outcome: an app whose update was interrupted is decided (and opens again) once its database
 * answers, however many checkpoints this build cannot read are kept on the same computer.
 * Fault (ENG-764 Codex r11 P2-4): the bounded read took the first 50 names in order, readable or
 * not. Fifty kept journals in an unknown format that sort ahead filled it at every start and
 * every background pass, so the readable checkpoint behind them was never looked at and its app
 * answered 409 for good.
 */
const UNREADABLE = 50;
const unreadableSlug = (n: number) => `aa-${String(n).padStart(2, "0")}`;
const checkpoint = (slug: string) => JSON.stringify({
  slug, listingId: `abc123:${slug}`, startedAt: "2026-12-08T00:00:00.000Z", replacing: false, previousGrant: null, previousRecord: null, trash: null,
  commit: { token: "11111111-2222-4333-8444-555555555555", versionId: "22222222-2222-4333-8444-555555555555" },
});

let root: string, homePath: string, checkpoints: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-starve-"));
  homePath = join(root, "home");
  checkpoints = join(homePath, "data/store-staging/checkpoints");
  await mkdir(checkpoints, { recursive: true });
  await mkdir(join(homePath, "system"), { recursive: true });
  await mkdir(join(homePath, "apps"), { recursive: true });
  // Journals a later build wrote: kept, and never decided by this one.
  await Promise.all(Array.from({ length: UNREADABLE }, (_, n) => writeFile(join(checkpoints, `${unreadableSlug(n)}.json`), JSON.stringify({ slug: unreadableSlug(n), format: 3 }))));
  // The one this build can decide sorts after all of them.
  await writeFile(join(checkpoints, "zeta.json"), checkpoint("zeta"));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe("a readable checkpoint behind fifty unreadable ones", () => {
  it("is among the checkpoints a pass reads, ahead of the ones nothing can be done with", async () => {
    const saved = await readInstallCheckpoints(homePath);

    expect(saved[0]).toMatchObject({ slug: "zeta", checkpoint: { slug: "zeta" } });
    // The unreadable ones are still reported (their apps stay undecided), and the read stays bounded.
    expect(saved.filter(entry => entry.unknownFormat)).toHaveLength(UNREADABLE);
    expect(saved.length).toBeLessThanOrEqual(100);
  });

  it("is decided at the next start: the database's answer settles it and its checkpoint goes", async () => {
    const committed = vi.fn(async () => false);

    const result = await reconcileInterruptedInstalls(homePath, { committed });

    expect(committed).toHaveBeenCalledWith("zeta", "11111111-2222-4333-8444-555555555555");
    expect(result.cleared).toEqual(["zeta"]);
    expect(result.pending).toHaveLength(UNREADABLE);
    expect(await readdir(checkpoints)).not.toContain("zeta.json");
  });

  it("keeps the number of unreadable checkpoints one pass reports bounded", async () => {
    await Promise.all(Array.from({ length: 30 }, (_, n) => writeFile(join(checkpoints, `bb-${String(n).padStart(2, "0")}.json`), JSON.stringify({ slug: `bb-${n}`, format: 3 }))));

    const saved = await readInstallCheckpoints(homePath);

    expect(saved[0]).toMatchObject({ slug: "zeta" });
    expect(saved.filter(entry => !entry.checkpoint)).toHaveLength(50);
  });

  it("is still read when a crash loop's temporary files fill the folder around it", async () => {
    // Other installs' leftovers are not checkpoints: they do not use up the names a pass looks at.
    await Promise.all(Array.from({ length: 1500 }, (_, n) => writeFile(join(checkpoints, `aa-00.json.00000000-0000-4000-8000-${String(n).padStart(12, "0")}.tmp`), "{")));

    const saved = await readInstallCheckpoints(homePath);

    expect(saved[0]).toMatchObject({ slug: "zeta" });
    expect(saved).toHaveLength(UNREADABLE + 1);
  });
});

/**
 * Outcome: the same, when one of the kept checkpoints cannot even be opened: the others are
 * still decided at the next start.
 * Fault (ENG-764 Codex r12, round-11 P2-4 partial): a journal that failed to open (EACCES)
 * rejected the read of all checkpoints, so the whole recovery pass stopped at it, at every start.
 */
describe.skipIf(process.getuid?.() === 0)("a checkpoint file that cannot be opened", () => {
  // The owner cannot read it (a restored home with another owner's modes). Root reads anything.
  beforeEach(async () => { await chmod(join(checkpoints, "aa-07.json"), 0o000); });

  it("is counted with the undecided ones, and does not stop the checkpoints after it from being read", async () => {
    const saved = await readInstallCheckpoints(homePath);

    expect(saved[0]).toMatchObject({ slug: "zeta", checkpoint: { slug: "zeta" } });
    expect(saved.find(entry => entry.slug === "aa-07")).toEqual({ slug: "aa-07", checkpoint: null, unknownFormat: true });
  });

  it("stays on the computer, undecided, while the start decides the others", async () => {
    const result = await reconcileInterruptedInstalls(homePath, { committed: async () => false });

    expect(result.cleared).toEqual(["zeta"]);
    expect(result.pending).toContain("aa-07");
    expect(await readdir(checkpoints)).toContain("aa-07.json");
  });
});

/**
 * Outcome: with more kept checkpoints than one pass looks at, a checkpoint this build can decide
 * is still reached: a later start looks where the earlier one stopped.
 * Fault (same finding): every pass looked at the first 500 names the folder lists. A checkpoint
 * listed after them was never read, however often the gateway restarted.
 */
describe("more checkpoints than one pass looks at", () => {
  const JOURNALS = 1200;
  it("reaches the ones listed later over the next starts, 500 names a start", async () => {
    await Promise.all(Array.from({ length: JOURNALS }, (_, n) => writeFile(join(checkpoints, `kept-${String(n).padStart(4, "0")}.json`), JSON.stringify({ slug: `kept-${n}`, format: 3 }))));
    // Two that can be decided, written over journals the folder lists past the first two passes'
    // reach and past the first pass's (rewriting a file keeps its place in the listing).
    // In the order the folder itself lists them (readdir would sort the names).
    const listed: string[] = [];
    for await (const entry of await opendir(checkpoints)) listed.push(entry.name);
    const late = [listed[700]!, listed[listed.length - 100]!].map(name => name.replace(/\.json$/, ""));
    for (const slug of late) await writeFile(join(checkpoints, `${slug}.json`), checkpoint(slug));
    const committed = vi.fn(async () => false);

    const decided: string[] = [];
    for (let start = 0; start < 4; start += 1) {
      const result = await reconcileInterruptedInstalls(homePath, { committed });
      decided.push(...result.cleared);
      // One start stays bounded: 50 it reads and 50 it does not.
      expect(result.cleared.length + result.pending.length).toBeLessThanOrEqual(100);
    }

    expect(decided).toEqual(expect.arrayContaining(late));
    const left = await readdir(checkpoints);
    for (const slug of late) expect(left).not.toContain(`${slug}.json`);
  }, 30_000);

  it("looks at the same checkpoints as the start did when it is asked again without a start", async () => {
    await Promise.all(Array.from({ length: JOURNALS }, (_, n) => writeFile(join(checkpoints, `kept-${String(n).padStart(4, "0")}.json`), JSON.stringify({ slug: `kept-${n}`, format: 3 }))));
    await reconcileInterruptedInstalls(homePath, { committed: null });

    const first = (await readInstallCheckpoints(homePath)).map(entry => entry.slug);
    const second = (await readInstallCheckpoints(homePath)).map(entry => entry.slug);

    expect(second).toEqual(first);
  }, 30_000);
});
