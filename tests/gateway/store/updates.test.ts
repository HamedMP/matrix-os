import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoreError, StoreUpdatesPageSchema, type StoreListingRelease } from "../../../packages/contracts/src/store/index.js";
import type { StorePlatformClient } from "../../../packages/gateway/src/store/platform-client.js";
import { createStoreUpdates } from "../../../packages/gateway/src/store/updates.js";

let root: string;
let homePath: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-updates-"));
  homePath = join(root, "home");
  await mkdir(join(homePath, "data/store-installs"), { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const listingId = (slug: string) => `abc123:${slug}`;

/** A community app as the installer leaves it: its files, and the record of what was installed. */
async function installed(slug: string, version = "1.0.0"): Promise<void> {
  const manifest = JSON.stringify({ name: `App ${slug}`, slug, runtime: "static", installed_from: { store: { listingId: listingId(slug), versionId: `version-${slug}`, version } } });
  const dir = join(homePath, "apps", slug);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "matrix.json"), manifest);
  await writeFile(join(dir, "index.html"), "<html></html>");
  await writeFile(join(homePath, "data/store-installs", `${slug}.json`), JSON.stringify({
    listingId: listingId(slug), versionId: `version-${slug}`, version, capabilities: [],
    files: { "matrix.json": sha(manifest), "index.html": sha("<html></html>") },
  }));
}

const release = (slug: string, version: string, extra: Partial<StoreListingRelease> = {}): StoreListingRelease => ({ id: listingId(slug), version, worksWith: [], ...extra });

function platform(lookup: NonNullable<StorePlatformClient["lookup"]>) {
  const listing = vi.fn(async () => { throw new Error("update checks read listings in batches"); });
  const client: StorePlatformClient = { catalog: async () => { throw new Error("unused"); }, listing, lookup };
  return { client, listing };
}

const updatesFor = (client: StorePlatformClient) => createStoreUpdates({ homePath, platform: client, keyring: async () => new Map(), computer: { version: "2026.12.1" } });

describe.skipIf(process.platform !== "linux")("store update checks (Codex P1-11)", () => {
  it("reads the releases of 60 installed apps in two batch requests, never one public listing each", async () => {
    const slugs = Array.from({ length: 60 }, (_, i) => `garden-${String(i + 1).padStart(2, "0")}`);
    for (const slug of slugs) await installed(slug);
    const requests: string[][] = [];
    const { client, listing } = platform(async ids => {
      requests.push([...ids]);
      return ids.map(id => release(id.slice("abc123:".length), id.endsWith("-07") || id.endsWith("-55") ? "1.1.0" : "1.0.0"));
    });

    const page = StoreUpdatesPageSchema.parse(await updatesFor(client).list());
    expect(page).toEqual({ items: [
      { slug: "garden-07", name: "App garden-07", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] },
      { slug: "garden-55", name: "App garden-55", fromVersion: "1.0.0", toVersion: "1.1.0", edited: false, newAccess: [] },
    ] });
    expect(requests.map(ids => ids.length)).toEqual([50, 10]);
    expect(requests.flat().sort()).toEqual(slugs.map(listingId));
    expect(listing).not.toHaveBeenCalled();
  });

  it("a batch the platform refuses is counted as unchecked; the other batch's updates are still returned", async () => {
    const slugs = Array.from({ length: 60 }, (_, i) => `garden-${String(i + 1).padStart(2, "0")}`);
    for (const slug of slugs) await installed(slug);
    const refused: string[] = [];
    const { client } = platform(async ids => {
      // The first request hits the platform's rate limit; the second is answered.
      if (refused.length === 0) { refused.push(...ids); throw new StoreError("busy"); }
      return ids.map(id => release(id.slice("abc123:".length), "1.1.0"));
    });

    const page = StoreUpdatesPageSchema.parse(await updatesFor(client).list());
    expect(refused).toHaveLength(50);
    expect(page.unchecked).toBe(50);
    const answered = slugs.filter(slug => !refused.includes(listingId(slug))).sort();
    expect(page.items.map(item => item.slug)).toEqual(answered);
    expect(page.items.every(item => item.toVersion === "1.1.0")).toBe(true);
    expect(page.incomplete).toBeUndefined();
  });

  it("when the platform answers nothing, no app is reported as up to date", async () => {
    await installed("garden");
    await installed("notes");
    const { client } = platform(async () => { throw new StoreError("unavailable"); });
    expect(await updatesFor(client).list()).toEqual({ items: [], unchecked: 2 });
  });

  it("a listing the platform no longer lists has no update and is not counted as unchecked", async () => {
    await installed("garden");
    await installed("withdrawn");
    const { client } = platform(async () => [release("garden", "1.2.0", { worksWith: [{ id: "gmail", name: "Gmail", optional: false, actions: ["send_email"] }] })]);
    expect(await updatesFor(client).list()).toEqual({ items: [
      { slug: "garden", name: "App garden", fromVersion: "1.0.0", toVersion: "1.2.0", edited: false, newAccess: ["gmail.send_email"] },
    ] });
  });

  it("a fault that is not a Store answer is not hidden as an unchecked app", async () => {
    await installed("garden");
    const { client } = platform(async () => { throw new TypeError("bug"); });
    await expect(updatesFor(client).list()).rejects.toBeInstanceOf(TypeError);
  });
});
