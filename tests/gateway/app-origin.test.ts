import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateAppIndexCache } from "../../packages/gateway/src/app-runtime/app-index.js";
import { createAppGalleryService } from "../../packages/gateway/src/app-gallery/service.js";
import { listApps } from "../../packages/gateway/src/apps.js";

/**
 * ENG-764 Codex r10 P2-5 (data half). Outcome: the Apps pane can list under Mine only the apps the
 * owner made, because the app catalog says where each app came from.
 * Fault: clients had only the manifest's author text to go by ("system" or not), so a Made by
 * Matrix starter (author "Matrix OS") and a community install (the publisher's text) both counted
 * as the owner's own. `origin` is decided from what the Store wrote: its install record, the
 * provenance its installer stamps, and the gallery's own manifest.
 */
const PLACEHOLDER = "__MATRIX_APP_DEFINITION__";
const folio = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
const RECORD = { listingId: "abc123:garden", versionId: "11111111-2222-4333-8444-555555555555", version: "1.0.0", capabilities: [], files: { "matrix.json": "0".repeat(64) } };

let root: string, homePath: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-app-origin-"));
  homePath = join(root, "home");
  await mkdir(join(homePath, "apps"), { recursive: true });
  invalidateAppIndexCache();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

async function app(slug: string, manifest: Record<string, unknown> = {}, folder = slug): Promise<void> {
  await mkdir(join(homePath, "apps", folder), { recursive: true });
  await writeFile(join(homePath, "apps", folder, "index.html"), "<html></html>");
  await writeFile(join(homePath, "apps", folder, "matrix.json"), JSON.stringify({ name: slug, slug, version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0", ...manifest }));
}
async function record(slug: string, value: unknown): Promise<void> {
  await mkdir(join(homePath, "data/store-installs"), { recursive: true });
  await writeFile(join(homePath, "data/store-installs", `${slug}.json`), typeof value === "string" ? value : JSON.stringify(value));
}
const origins = async () => { invalidateAppIndexCache(); return Object.fromEntries((await listApps(homePath)).map(entry => [entry.slug ?? entry.file, entry.origin])); };

describe.skipIf(process.platform !== "linux")("where an app in the catalog came from", () => {
  it("tells an app Matrix ships, an app the owner made and a legacy page apart", async () => {
    await app("notes", { author: "system" });
    await app("budget");
    await writeFile(join(homePath, "apps/todo.html"), "<html></html>");
    expect(await origins()).toEqual({ notes: "system", budget: "owner", "todo.html": "owner" });
  });

  it("a Made by Matrix starter the gallery installed is a Store install, whatever its author text", async () => {
    await mkdir(join(root, "starter/dist"), { recursive: true });
    await mkdir(join(root, "starter/src"));
    await writeFile(join(root, "catalog.json"), JSON.stringify({ version: 1, apps: [folio] }));
    await writeFile(join(root, "starter/dist/index.html"), `<script type="application/json" id="matrix-app-definition">${PLACEHOLDER}</script>`);
    await writeFile(join(root, "starter/index.html"), `<script>${PLACEHOLDER}</script>`);
    await writeFile(join(root, "starter/src/definition.json"), "{}");
    await writeFile(join(root, "starter/package.json"), '{"scripts":{"build":"vite build"}}');
    await createAppGalleryService({ homePath, catalogPath: join(root, "catalog.json"), templatePath: join(root, "starter") }).install("folio");
    // The owner's own app that only says "Matrix OS" is still the owner's.
    await app("ledger", { author: "Matrix OS" });
    expect(await origins()).toEqual({ folio: "store", ledger: "owner" });
  });

  it("a community install is a Store install by the installer's stamp, even when its manifest claims to be Matrix's", async () => {
    await app("garden", { author: "system", listingTrust: "community", installed_from: { store: { listingId: RECORD.listingId, versionId: RECORD.versionId, version: "1.0.0" } } });
    expect(await origins()).toEqual({ garden: "store" });
  });

  it("the Store's install record decides when the manifest no longer says so", async () => {
    // The owner edited the manifest of an installed app: the stamp is gone, the record is not.
    await app("garden");
    await record("garden", RECORD);
    // A record nobody can read still marks its app as the Store's.
    await app("planner");
    await record("planner", "{not json");
    expect(await origins()).toEqual({ garden: "store", planner: "store" });
  });

  it("a record kept for an uninstalled app does not claim the app the owner made later under that name", async () => {
    await app("garden");
    await record("garden", { ...RECORD, retired: { entryId: "33333333-2222-4333-8444-555555555555", grant: null, createdRecord: false } });
    // A record is about apps/<slug>: an app with that slug in another folder is not what it installed.
    await app("planner", {}, "drafts/planner");
    await record("planner", RECORD);
    expect(await origins()).toEqual({ garden: "owner", planner: "owner" });
  });

  // Outcome: Mine never claims a Store app whose manifest the owner edited, also on a computer
  // where the Store's record of it cannot be opened.
  // Fault (ENG-764 Codex r12, round-11 P3-2): when the record read failed the catalog left
  // `origin` out, and the Apps pane counts an app without one as the owner's own.
  it.skipIf(process.getuid?.() === 0)("an app whose Store record cannot be opened is not reported as the owner's", async () => {
    // The stamp is gone (an edited manifest) and the record is there but unreadable to the gateway.
    await app("garden");
    await record("garden", RECORD);
    await chmod(join(homePath, "data/store-installs/garden.json"), 0o000);
    // An app Matrix ships stays Matrix's, and an app with no record at all stays the owner's.
    await app("notes", { author: "system" });
    await record("notes", RECORD);
    await chmod(join(homePath, "data/store-installs/notes.json"), 0o000);
    await app("budget");

    expect(await origins()).toEqual({ garden: "store", notes: "system", budget: "owner" });
  });
});
