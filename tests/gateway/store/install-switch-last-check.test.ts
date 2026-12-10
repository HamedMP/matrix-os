import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreError } from "../../../packages/contracts/src/store/index.js";
import { installCommunityApp, replaceWithTrash, type StoreAppRegistry } from "../../../packages/gateway/src/store/community-installer.js";

/**
 * Outcome: once installs are switched off for this owner (or the org takes its approval back), a
 * community update that has not swapped the app yet does not swap it: the installed version, its
 * grant and its record stay, and the owner is told installs are paused.
 * Fault (ENG-764 Codex r11, round-10 P1-4 partial): the publication asked the switch as soon as
 * it held the lock, and then scanned and hashed the installed app and moved it to Trash. A pause
 * during that work was followed by the rename that publishes the new version.
 *
 * The real installer; `authorize` is the caller's switch-and-org answer, scripted.
 */
const LISTING_ID = "abc123:garden";
const V1 = "11111111-2222-4333-8444-555555555555";
const V2 = "22222222-2222-4333-8444-555555555555";
const CALENDAR = { id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events"] };
const MANIFEST = { name: "Garden", slug: "garden", runtime: "static", version: "0.0.1", storage: { tables: { plants: { columns: { name: "text" } } } } };

let root: string, homePath: string;
let paused: boolean;
let asked: number;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-last-check-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  paused = false;
  asked = 0;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

/** An owner database whose transaction commits when the publication inside it succeeded. */
const tables: StoreAppRegistry = { register: async (_app, beforeCommit) => { await beforeCommit?.(); } };
const authorize = async (): Promise<void> => { asked += 1; if (paused) throw new StoreError("paused"); };
function release(versionId: string, extra: Partial<Parameters<typeof installCommunityApp>[0]> = {}) {
  return installCommunityApp({
    homePath, jobId: randomUUID(), skipped: [], tables, manifest: MANIFEST, authorize,
    files: [{ path: "index.html", bytes: Buffer.from(versionId === V1 ? "<html>v1</html>" : "<html>v2</html>") }],
    signed: { listingId: LISTING_ID, versionId, version: versionId === V1 ? "1.0.0" : "1.1.0", slug: "garden", name: "Garden", capabilities: [CALENDAR] } as never,
    ...extra,
  });
}
const text = (path: string) => readFile(join(homePath, path), "utf8");
const names = (path: string) => readdir(join(homePath, path)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
const installed = async () => ({ page: await text("apps/garden/index.html"), record: await text("data/store-installs/garden.json"), policy: await text("system/app-capabilities.json") });

describe.skipIf(process.platform !== "linux")("the switch and org answer right before a community update is published", () => {
  it("a pause while the installed app is scanned keeps the installed version", async () => {
    await release(V1);
    const before = await installed();
    let scans = 0;

    await expect(release(V2, {
      replaceExisting: replaceWithTrash(homePath, "garden"),
      // The installed app is read and hashed twice: before the lock, and with it held. The
      // platform switches installs off during the second.
      checkReplacement: async () => { if ((scans += 1) === 2) paused = true; },
    })).rejects.toMatchObject({ code: "paused" });

    expect(scans).toBe(2);
    expect(await installed()).toEqual(before);
    expect(await names("apps")).toEqual(["garden"]);
    expect(await names("data/store-staging/checkpoints")).toEqual([]);
  });

  it("a pause while the installed app moves to Trash puts it back, with its grant and its record", async () => {
    await release(V1);
    const before = await installed();
    const toTrash = replaceWithTrash(homePath, "garden");

    await expect(release(V2, {
      replaceExisting: async target => { const moved = await toTrash(target); paused = true; return moved; },
    })).rejects.toMatchObject({ code: "paused" });

    expect(await installed()).toEqual(before);
    expect(await names("apps")).toEqual(["garden"]);
    expect(await names("data/store-staging/checkpoints")).toEqual([]);
  });

  it("a first install paused while its grant is written publishes nothing", async () => {
    await expect(release(V1, { onProgress: step => { if (step === "grants") paused = true; } })).rejects.toMatchObject({ code: "paused" });

    expect(await names("apps")).toEqual([]);
    expect(await names("data/store-installs")).toEqual([]);
    expect(await names("data/store-staging/checkpoints")).toEqual([]);
  });

  it("with installs on throughout, the update is published", async () => {
    await release(V1);
    asked = 0;

    await release(V2, { replaceExisting: replaceWithTrash(homePath, "garden") });

    expect(await text("apps/garden/index.html")).toBe("<html>v2</html>");
    // Before anything changes, and again as the last thing before the new version is visible.
    expect(asked).toBe(2);
  });
});
