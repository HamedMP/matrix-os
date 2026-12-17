import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultWatcher } from "../../../packages/gateway/src/brain/indexer/watcher.js";

async function waitFor(check: () => boolean, ms: number) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
  return check();
}

describe("Brain vault watcher", () => {
  let root: string;
  let watcher: VaultWatcher | null = null;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "brain-watch-"));
    await mkdir(join(root, "Inbox"));
  });
  afterEach(async () => {
    await watcher?.close();
    watcher = null;
    await rm(root, { recursive: true, force: true });
  });

  it("reports Markdown changes and ignores temps, dot files and other files", async () => {
    const seen: string[] = [];
    let rescans = 0;
    watcher = new VaultWatcher({ root, onPaths: async (paths) => { seen.push(...paths); }, onRescan: async () => { rescans++; } });
    watcher.start();
    await waitFor(() => rescans > 0, 3_000); // ready → one catch-up rescan
    await writeFile(join(root, "Inbox/.a.md.tmp-123e4567-e89b-42d3-a456-426614174000"), "x");
    await writeFile(join(root, "Inbox/.hidden.md"), "x");
    await writeFile(join(root, "Inbox/image.png"), "x");
    await writeFile(join(root, "Inbox/real.md"), "x");
    expect(await waitFor(() => seen.includes("Inbox/real.md"), 2_000)).toBe(true);
    await new Promise((done) => setTimeout(done, 300));
    expect(seen).toEqual(["Inbox/real.md"]);
  });

  it("drops the debounce map on overflow and asks for one full rescan", async () => {
    const seen: string[] = [];
    let rescans = 0;
    watcher = new VaultWatcher({ root, maxPending: 3, debounceMs: 400, onPaths: async (paths) => { seen.push(...paths); }, onRescan: async () => { rescans++; } });
    watcher.start();
    await waitFor(() => rescans > 0, 3_000);
    const before = rescans;
    for (let i = 0; i < 6; i++) await writeFile(join(root, `Inbox/n${i}.md`), "x");
    expect(await waitFor(() => rescans > before, 3_000)).toBe(true);
    expect(seen.length).toBeLessThanOrEqual(3);
  });

  it("still delivers changes in polling mode within 7 s", async () => {
    const seen: string[] = [];
    let rescans = 0;
    const modes: string[] = [];
    watcher = new VaultWatcher({ root, forcePolling: true, onPaths: async (paths) => { seen.push(...paths); }, onRescan: async () => { rescans++; }, onModeChange: (mode) => modes.push(mode) });
    watcher.start();
    expect(modes).toEqual(["polling"]);
    await waitFor(() => rescans > 0, 7_000);
    await writeFile(join(root, "Inbox/polled.md"), "x");
    expect(await waitFor(() => seen.includes("Inbox/polled.md"), 7_000)).toBe(true);
  }, 20_000);
});
