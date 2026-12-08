import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppGalleryService } from "../../packages/gateway/src/app-gallery/service.js";
import { PrivateStage } from "../../packages/gateway/src/app-gallery/filesystem.js";
import { trashList } from "../../packages/gateway/src/trash.js";

/**
 * Outcome: a starter whose copy stopped part way (a write failure, a gateway restart) installs on
 * the next try. Fault: the half-copied folder had no manifest, so every later install saw a name
 * conflict (ENG-764 P1-5). The gallery now knows which folder is its own unfinished copy.
 */
const placeholder = "__MATRIX_APP_DEFINITION__";
const definition = { id: "folio", name: "Folio", collection: "personal", category: "Finance", description: "A ledger", tagline: "Your spending", icon: "wallet", accent: "forest", view: "finance", entity: "Expense", fields: [{ key: "amount", label: "Amount", kind: "money" }], services: [], importGoal: "Extract receipts", highlights: ["Currency totals"] };
let root: string, homePath: string, catalogPath: string, templatePath: string;
const service = () => createAppGalleryService({ homePath, catalogPath, templatePath });
const target = (name = "") => join(homePath, "apps/folio", name);
const recordPath = () => join(homePath, "data/app-gallery-installs/folio.json");
const stageRoot = () => join(homePath, "data/app-gallery-staging");
const trashed = async () => (await trashList(homePath)).entries.map(entry => entry.originalPath);

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-gallery-copy-"));
  homePath = join(root, "home"); catalogPath = join(root, "catalog.json"); templatePath = join(root, "starter");
  await mkdir(homePath); await mkdir(join(templatePath, "dist"), { recursive: true }); await mkdir(join(templatePath, "src"));
  await writeFile(catalogPath, JSON.stringify({ version: 1, apps: [definition] }));
  await writeFile(join(templatePath, "dist/index.html"), `<script type="application/json" id="matrix-app-definition">${placeholder}</script>`);
  await writeFile(join(templatePath, "index.html"), `<script>${placeholder}</script>`);
  await writeFile(join(templatePath, "src/definition.json"), "{}");
  await writeFile(join(templatePath, "package.json"), '{"scripts":{"build":"vite build"}}');
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

/** The copy stops after `files` files reached the app folder; nothing after that is published. */
async function stoppedCopy(files = 2): Promise<void> {
  const publish = PrivateStage.prototype.publish;
  let published = 0;
  const spy = vi.spyOn(PrivateStage.prototype, "publish").mockImplementation(async function(this: PrivateStage, name, destination, leaf) {
    if (published >= files) throw Object.assign(new Error("write failed"), { code: "EIO" });
    published += 1;
    return publish.call(this, name, destination, leaf);
  });
  try { await expect(service().install("folio")).rejects.toThrow("write failed"); }
  finally { spy.mockRestore(); }
  expect((await readdir(target())).length).toBeGreaterThan(0);
  await expect(readFile(target("matrix.json"))).rejects.toMatchObject({ code: "ENOENT" });
}

describe.skipIf(process.platform !== "linux")("a starter copy that stopped part way (ENG-764 P1-5)", () => {
  it("is moved to Trash and the starter installs on the next try, in a new gateway process too", async () => {
    await stoppedCopy();
    expect((await service().list())[0]!.installed).toBe(false);
    // A new service is what a restarted gateway has: nothing in memory about the first attempt.
    expect(await service().install("folio")).toEqual({ status: "installed", slug: "folio", name: "Folio", path: "apps/folio" });
    expect(JSON.parse(await readFile(target("matrix.json"), "utf8")).slug).toBe("folio");
    expect(await readFile(target("index.html"), "utf8")).toBe(`<script>${placeholder}</script>`);
    // The half copy is recoverable, not deleted; nothing private is left behind.
    expect(await trashed()).toEqual(["apps/folio"]);
    expect(await readdir(stageRoot())).toEqual([]);
    expect(JSON.parse(await readFile(recordPath(), "utf8"))).toMatchObject({ id: "folio", state: "installed" });
    expect(await service().isVerifiedStarter("folio")).toBe(true);
  });

  it("recovers the unfinished copy on request, and only that", async () => {
    expect(await service().recoverIncomplete("folio")).toBe(false);
    await stoppedCopy();
    expect(await service().recoverIncomplete("folio")).toBe(true);
    await expect(stat(target())).rejects.toMatchObject({ code: "ENOENT" });
    expect(await trashed()).toEqual(["apps/folio"]);
    expect(await service().recoverIncomplete("folio")).toBe(false);
    await service().install("folio");
    expect(await service().recoverIncomplete("folio")).toBe(false);
    expect(JSON.parse(await readFile(target("matrix.json"), "utf8")).slug).toBe("folio");
  });

  it("keeps what the owner put in the half-copied folder: it is in Trash, not gone", async () => {
    await stoppedCopy();
    await writeFile(target("my-notes.txt"), "owner words");
    await service().install("folio");
    const entry = (await trashList(homePath)).entries[0]!;
    expect(await readFile(join(homePath, entry.trashPath, "my-notes.txt"), "utf8")).toBe("owner words");
  });

  it("never moves a folder the owner put in the place of the unfinished copy", async () => {
    await stoppedCopy();
    await rename(target(), join(homePath, "apps/folio-half"));
    await mkdir(target());
    await writeFile(target("mine.txt"), "keep");
    await expect(service().install("folio")).rejects.toMatchObject({ status: 409 });
    expect(await readFile(target("mine.txt"), "utf8")).toBe("keep");
    expect(await trashed()).toEqual([]);
  });

  it("never moves an unfinished copy the owner has since given a manifest", async () => {
    await stoppedCopy();
    await writeFile(target("matrix.json"), JSON.stringify({ name: "Mine", slug: "mine", runtime: "static", runtimeVersion: "^1.0.0", version: "1.0.0" }));
    await expect(service().install("folio")).rejects.toMatchObject({ status: 409 });
    expect(JSON.parse(await readFile(target("matrix.json"), "utf8")).name).toBe("Mine");
    expect(await trashed()).toEqual([]);
  });

  it("never moves an owner folder that no gallery copy explains", async () => {
    await mkdir(target(), { recursive: true });
    await writeFile(target("notes.txt"), "keep");
    await expect(service().install("folio")).rejects.toMatchObject({ status: 409 });
    expect(await service().recoverIncomplete("folio")).toBe(false);
    expect(await readFile(target("notes.txt"), "utf8")).toBe("keep");
  });

  it("removes the empty folder a stop right after its creation left, and nothing with content", async () => {
    // What the gallery had written when it stopped: the copy was starting, the folder not yet identified.
    await mkdir(join(homePath, "data/app-gallery-installs"), { recursive: true, mode: 0o700 });
    await writeFile(recordPath(), JSON.stringify({ id: "folio", state: "copying", at: new Date().toISOString() }), { mode: 0o600 });
    await mkdir(target(), { recursive: true });
    await writeFile(target("mine.txt"), "keep");
    await expect(service().install("folio")).rejects.toMatchObject({ status: 409 });
    expect(await readFile(target("mine.txt"), "utf8")).toBe("keep");
    await rm(target("mine.txt"));
    await writeFile(recordPath(), JSON.stringify({ id: "folio", state: "copying", at: new Date().toISOString() }), { mode: 0o600 });
    expect((await service().install("folio")).status).toBe("installed");
    expect(await trashed()).toEqual([]);
  });

  describe("a gateway that stopped after the installed record and before the manifest (Codex r5)", () => {
    /** Leaves the home exactly as a process killed right before the manifest publish leaves it. */
    async function stoppedBeforeManifest(): Promise<void> {
      const publish = PrivateStage.prototype.publish;
      let recordAtStop: string | undefined;
      const spy = vi.spyOn(PrivateStage.prototype, "publish").mockImplementation(async function(this: PrivateStage, name, destination, leaf) {
        if (leaf !== "matrix.json") return publish.call(this, name, destination, leaf);
        recordAtStop = await readFile(recordPath(), "utf8");
        throw Object.assign(new Error("stopped"), { code: "EIO" });
      });
      try { await expect(service().install("folio")).rejects.toThrow("stopped"); }
      finally { spy.mockRestore(); }
      // A killed process runs no cleanup: the record is what it was at that moment.
      await writeFile(recordPath(), recordAtStop!);
      await expect(readFile(target("matrix.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(target("index.html"), "utf8")).toBe(`<script>${placeholder}</script>`);
    }

    it("the manifestless folder is never a verified starter, and the starter installs on the next try", async () => {
      await stoppedBeforeManifest();
      expect(await service().isVerifiedStarter("folio")).toBe(false);
      expect((await service().list())[0]!.installed).toBe(false);
      expect(await service().install("folio")).toEqual({ status: "installed", slug: "folio", name: "Folio", path: "apps/folio" });
      expect(JSON.parse(await readFile(target("matrix.json"), "utf8")).slug).toBe("folio");
      expect(await trashed()).toEqual(["apps/folio"]);
      expect(await service().isVerifiedStarter("folio")).toBe(true);
    });

    it("the Store's recovery clears it too, and keeps what the owner added in Trash", async () => {
      await stoppedBeforeManifest();
      await writeFile(target("my-notes.txt"), "owner words");
      expect(await service().recoverIncomplete("folio")).toBe(true);
      await expect(stat(target())).rejects.toMatchObject({ code: "ENOENT" });
      const entry = (await trashList(homePath)).entries[0]!;
      expect(await readFile(join(homePath, entry.trashPath, "my-notes.txt"), "utf8")).toBe("owner words");
      expect(await service().recoverIncomplete("folio")).toBe(false);
    });

    it("an owner folder in the place of that copy is never moved", async () => {
      await stoppedBeforeManifest();
      await rename(target(), join(homePath, "apps/folio-half"));
      await mkdir(target());
      await writeFile(target("mine.txt"), "keep");
      await expect(service().install("folio")).rejects.toMatchObject({ status: 409 });
      expect(await service().recoverIncomplete("folio")).toBe(false);
      expect(await readFile(target("mine.txt"), "utf8")).toBe("keep");
      expect(await trashed()).toEqual([]);
    });

    it("an owner folder under the name of a starter that was installed and removed is never moved", async () => {
      await service().install("folio");
      await rename(target(), join(root, "removed"));
      await mkdir(target());
      await writeFile(target("mine.txt"), "keep");
      await expect(service().install("folio")).rejects.toMatchObject({ status: 409 });
      expect(await readFile(target("mine.txt"), "utf8")).toBe("keep");
      expect(await trashed()).toEqual([]);
    });
  });

  it("clears the private staging a stopped gateway left, so later installs are not refused", async () => {
    const old = new Date(Date.now() - 60 * 60_000);
    for (let index = 0; index < 4; index += 1) {
      const slot = join(stageRoot(), `slot-${index}`);
      await mkdir(slot, { recursive: true, mode: 0o700 });
      await writeFile(join(slot, "file-0"), "abandoned template bytes", { mode: 0o600 });
      await utimes(slot, old, old);
    }
    // One of them holds something the gallery never wrote: it is kept for recovery.
    await writeFile(join(stageRoot(), "slot-3/unknown"), "?");
    await utimes(join(stageRoot(), "slot-3"), old, old);
    expect((await service().install("folio")).status).toBe("installed");
    expect(await readdir(stageRoot())).toEqual(["slot-3"]);
    expect(await readdir(join(stageRoot(), "slot-3"))).toEqual(["unknown"]);
  });

  it("leaves staging that is in use alone", async () => {
    for (let index = 0; index < 4; index += 1) {
      await mkdir(join(stageRoot(), `slot-${index}`), { recursive: true, mode: 0o700 });
      await writeFile(join(stageRoot(), `slot-${index}`, "file-0"), "being written", { mode: 0o600 });
    }
    await expect(service().install("folio")).rejects.toThrow(/requires recovery/);
    expect((await readdir(stageRoot())).sort()).toEqual(["slot-0", "slot-1", "slot-2", "slot-3"]);
  });
});
