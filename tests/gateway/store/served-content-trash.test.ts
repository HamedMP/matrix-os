import { lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes.js";
import { installCommunityApp } from "../../../packages/gateway/src/store/community-installer.js";
import { killListPath } from "../../../packages/gateway/src/store/kill-list.js";
import { fileDelete } from "../../../packages/gateway/src/trash.js";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});

/**
 * Outcome: opening one file of an app in Trash costs the same whether Trash holds one item or
 * thousands. Fault (ENG-764 Codex r7 new P2-5): the Store's provenance check listed the whole
 * Trash to find one entry, which stats every item in it (up to 10,000) and parses the index again,
 * for every code file read.
 */
const SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
const OTHERS = 40;
let root: string, homePath: string, app: Hono;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-trash-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  app = new Hono();
  registerFileRoutes(app, { homePath });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function installGarden(): Promise<void> {
  await installCommunityApp({
    homePath, jobId: "job-1", skipped: [], tables: null, manifest: {},
    files: [{ path: "index.html", bytes: Buffer.from("<html></html>") }, { path: "icon.svg", bytes: Buffer.from(SVG) }, { path: "art/logo.svg", bytes: Buffer.from(SVG) }],
    signed: { listingId: "pub1:garden", versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0", slug: "garden", name: "Garden", capabilities: [] } as never,
  });
}

/** The Trash items (".trash/<uuid>") other than `own` that the code under test asked the file system about. */
const unrelatedStats = (own: string) => vi.mocked(lstat).mock.calls.map(([path]) => String(path))
  .filter(path => /\/\.trash\/[0-9a-f]{8}-[0-9a-f-]{27}/.test(path) && !path.includes(own));
const indexReads = () => vi.mocked(open).mock.calls.filter(([path]) => String(path).endsWith("/.trash/.manifest.json")).length;

describe("Store code in Trash is found without walking the Trash (ENG-764)", () => {
  it("a read stats nothing but its own entry, and reads the Trash index once while it is unchanged", async () => {
    await installGarden();
    await mkdir(join(homePath, "notes"));
    for (let i = 0; i < OTHERS; i += 1) {
      await writeFile(join(homePath, "notes", `note-${i}.txt`), "x");
      expect((await fileDelete(homePath, `notes/note-${i}.txt`)).ok).toBe(true);
    }
    const moved = await fileDelete(homePath, "apps/garden");
    expect(moved.ok).toBe(true);
    const own = moved.trashPath!.slice(".trash/".length);

    vi.mocked(lstat).mockClear();
    vi.mocked(open).mockClear();
    const first = await app.request(`/files/${moved.trashPath}/icon.svg`);
    // Still recognised as the Store app's code: inert, as before.
    expect(first.status).toBe(200);
    expect(first.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(first.headers.get("cache-control")).toMatch(/no-store/);
    expect(unrelatedStats(own)).toEqual([]);
    expect(indexReads()).toBe(1);

    // More files of the same app: the index is not read and parsed again.
    for (const file of ["art/logo.svg", "index.html", "icon.svg"]) {
      const next = await app.request(`/files/${moved.trashPath}/${file}`);
      expect(next.headers.get("content-disposition"), file).toMatch(/^attachment/);
    }
    expect(unrelatedStats(own)).toEqual([]);
    expect(indexReads()).toBe(1);
  });

  it("a Trash that changed is read again: a quarantined app's folder trashed after the last read is refused", async () => {
    await installGarden();
    await mkdir(join(homePath, "data"), { recursive: true });
    await writeFile(killListPath(homePath), JSON.stringify({ sequence: 1, listingIds: ["pub1:garden"] }));
    await mkdir(join(homePath, "notes"));
    await writeFile(join(homePath, "notes/a.svg"), SVG);
    const note = await fileDelete(homePath, "notes/a.svg");
    // The index is read (and remembered) before anything of the app is in it.
    expect((await app.request(`/files/${note.trashPath}`)).status).toBe(200);
    // A folder from inside the app has no manifest of its own: only the Trash index says whose it was.
    const nested = await fileDelete(homePath, "apps/garden/art");
    expect((await app.request(`/files/${nested.trashPath}/logo.svg`)).status).toBe(403);
    // The owner's own trashed file is still theirs.
    expect((await app.request(`/files/${note.trashPath}`)).status).toBe(200);
  });
});
