import { resolveActiveDesignId } from "../apps.js";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod/v4";
import { AppGalleryCatalogSchema, type GalleryApp, type GalleryAppListing, type GalleryInstallResult } from "@matrix-os/contracts/app-gallery";
// The Matrix Store creates these tables before it installs a starter, so both read one definition.
import { GALLERY_APP_TABLES } from "@matrix-os/contracts/app-gallery";
import { AppManifestSchema } from "../app-runtime/manifest-schema.js";
import { rmdir } from "node:fs/promises";
import { createPrivateStage, DEFAULT_LIMITS, GalleryError, isFsError, pinDirectory, readLimited, readTemplate, sweepAbandonedStages, type GalleryLimits } from "./filesystem.js";
import { fileDelete } from "../trash.js";
import type { PinnedDirectory } from "./pinned-directory.js";
import { indexOwnerApps, isOwnerFileUnavailable, readOwnerManifest } from "./owner-index.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { GalleryFileError } from "./pinned-directory.js";
import { readGalleryInstallRecord, removeGalleryInstallRecord, writeGalleryInstallRecord } from "./install-record.js";
import { isGalleryManifest } from "../store/gallery-provenance.js";

const IdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/);
const PLACEHOLDER = "__MATRIX_APP_DEFINITION__";
// Same path depth for src/app-gallery and compiled dist/app-gallery; never read an owner-mutable catalog.
const BUNDLED_HOME = fileURLToPath(new URL("../../../../home/", import.meta.url));
export interface AppGalleryOptions {
  homePath: string;
  catalogPath?: string;
  templatePath?: string;
  limits?: Partial<GalleryLimits>;
}
export interface GalleryInstallOptions {
  /**
   * The caller's last word before anything is published (the Matrix Store's org approval). The
   * gallery calls it with the owner-file lock held, right before it copies, so no other writer can
   * stretch the time between the answer and the publication. A rejection is thrown as it is and
   * nothing is published. The caller bounds it: the lock is held for as long as it takes.
   */
  authorize?: () => Promise<void>;
  /**
   * Asked once more at the visibility boundary: after the template was read and copied (which
   * takes time, with the lock held), right before the record and the manifest that make the copy
   * an app. A rejection is thrown as it is; the copy never becomes visible and leaves as any
   * unfinished copy does (to Trash). The caller bounds it, like `authorize`.
   */
  beforeVisible?: () => Promise<void>;
}
export interface AppGalleryService {
  list(): Promise<GalleryAppListing[]>;
  install(id: string, options?: GalleryInstallOptions): Promise<GalleryInstallResult>;
  /**
   * Moves this starter's unfinished copy (one that stopped before its manifest) out of apps/<id>,
   * to Trash. True when it did; false when the folder is absent, finished, or not the gallery's.
   * It takes the owner-file lock itself. `install` does the same before it copies.
   */
  recoverIncomplete?(id: string): Promise<boolean>;
}
export interface AppGalleryProvenance {
  /**
   * True only when apps/<id> is the bundled starter this gallery installed: its own install record
   * says so, and the folder still carries the gallery's manifest. The app bridges give a starter
   * the owner's integration inventory on this answer, never on the slug.
   */
  isVerifiedStarter(id: string): Promise<boolean>;
}

function manifestFor(definition: GalleryApp) {
  return AppManifestSchema.parse({
    name: definition.name, slug: definition.id, description: definition.description,
    category: definition.category, icon: `gallery-${definition.id}`, author: "Matrix OS", version: "1.0.0",
    runtime: "vite", runtimeVersion: "^24.0.0", database: "postgres", scope: "personal", listingTrust: "first_party",
    permissions: [], build: { command: "pnpm exec vite build", output: "dist" },
    storage: { tables: GALLERY_APP_TABLES },
  });
}
function injectedFiles(files: Map<string, Buffer>, definition: GalleryApp, icon: Buffer): Map<string, Buffer> {
  const installedDefinition = { ...definition, iconDataUrl: `data:image/png;base64,${icon.toString("base64")}` };
  const json = JSON.stringify(installedDefinition).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
  const built = files.get("dist/index.html")?.toString("utf8");
  if (!built || built.split(PLACEHOLDER).length !== 2 || !files.has("src/definition.json")) throw new GalleryError(503, "Invalid starter definition boundary");
  files.set("dist/index.html", Buffer.from(built.replace(PLACEHOLDER, () => json)));
  const source = files.get("index.html")?.toString("utf8");
  if (!source || source.split(PLACEHOLDER).length !== 2) throw new GalleryError(503, "Invalid source definition boundary");
  // Preserve the source placeholder: owner rebuilds must use their edited definition.json fallback.
  files.set("src/definition.json", Buffer.from(JSON.stringify(installedDefinition, null, 2) + "\n"));
  files.set("dist/app-icon.png", icon);
  files.set("public/app-icon.png", icon);
  return files;
}

export function createAppGalleryService(options: AppGalleryOptions): AppGalleryService & AppGalleryProvenance {
  const home = resolve(options.homePath);
  const catalogPath = options.catalogPath ?? join(BUNDLED_HOME, "system/app-gallery.json");
  const templatePath = options.templatePath ?? join(BUNDLED_HOME, "app-templates/connected-starter");
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  // At most two concurrent bounded template copies; remove on settlement. No stale registry.
  const inFlight = new Map<string, Promise<GalleryInstallResult>>();
  async function catalog() {
    return AppGalleryCatalogSchema.parse(JSON.parse((await readLimited(catalogPath, limits.maxCatalogBytes)).toString("utf8")));
  }
  async function existing(apps: PinnedDirectory, id: string): Promise<GalleryInstallResult | null> {
    let directory: PinnedDirectory | undefined;
    try {
      directory = await apps.child(id);
      const { manifest } = await readOwnerManifest(directory);
      if (!manifest || manifest.slug !== id) return null;
      return { status: "already_installed", slug: id, name: manifest.name, path: `apps/${id}` };
    } catch (error) {
      if (isOwnerFileUnavailable(error) || isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR") || error instanceof SyntaxError) return null;
      throw error;
    } finally { await directory?.close(); }
  }
  /**
   * Takes the gallery's own unfinished copy out of apps/<id>, and nothing else. The folder is that
   * copy only when the record says a copy was under way (or was about to get its manifest: see
   * below), the folder is the one that copy created
   * (same device and inode; or still empty, when the copy stopped before it could note them), and
   * it has no manifest (the gallery publishes it last, so a folder with one was finished or is the
   * owner's). It goes to Trash with whatever the owner added to it; an empty one is removed.
   * Callers hold withOwnerFileMutation(home).
   */
  async function recoverIncompleteCopy(owner: PinnedDirectory, apps: PinnedDirectory, id: string): Promise<boolean> {
    const record = await readGalleryInstallRecord(owner, id);
    if (!record) return false;
    // "installed" is written right before the manifest, so a stop between the two leaves a
    // manifestless folder under an installed record. Only the identified folder is that copy: an
    // installed record without one (an older record, or a starter removed since) explains nothing.
    if (record.state === "installed" && (record.dev === undefined || record.ino === undefined)) return false;
    let folder: PinnedDirectory;
    try { folder = await apps.child(id); }
    catch (error) {
      if (["ENOENT", "ENOTDIR", "ELOOP"].some(code => isFsError(error, code))) return false;
      throw error;
    }
    let entries = 0;
    try {
      for await (const entry of await folder.entries()) {
        if (entry.name === "matrix.json" || ++entries > 4096) return false;
      }
      const identity = await folder.identity();
      const created = record.dev === undefined || record.ino === undefined
        ? entries === 0
        : record.dev === identity.dev && record.ino === identity.ino;
      if (!created) return false;
    } finally { await folder.close(); }
    if (entries === 0) await rmdir(`${apps.path}/${id}`);
    else if (!(await fileDelete(home, `apps/${id}`)).ok) throw new GalleryError(409, "An incomplete app could not be moved to Trash");
    await removeGalleryInstallRecord(owner, id);
    return true;
  }
  async function installDefinition(definition: GalleryApp, beforeVisible?: () => Promise<void>): Promise<GalleryInstallResult> {
    const owner = await pinDirectory(home);
    let apps: PinnedDirectory | undefined;
    // The caller refused at the visibility boundary: the copy made here is taken out again.
    let refused = false;
    try {
      try { apps = await owner.child("apps"); }
      catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
      const index = apps ? await indexOwnerApps(apps, await resolveActiveDesignId(home)) : null;
      if (index?.unavailable) throw new GalleryError(409, "Owner app identity cannot be verified");
      if (index?.entries.has(definition.id)) {
        const indexed = index.entries.get(definition.id);
        if (!indexed) throw new GalleryError(409, "Owner app cannot be opened from the current catalog");
        return indexed;
      }
      const installed = apps ? await existing(apps, definition.id) : null;
      if (installed) return installed;
      // A copy of this starter that stopped before its manifest goes to Trash; this one starts clean.
      if (apps) await recoverIncompleteCopy(owner, apps, definition.id);
      // Validate and prepare everything privately before creating any discoverable app folder.
      const icon = await readLimited(join(BUNDLED_HOME, "apps/app-gallery/src/assets/icons", `${definition.id}.png`), limits.maxFileBytes);
      const files = injectedFiles(await readTemplate(templatePath, limits), definition, icon);
      const manifest = Buffer.from(JSON.stringify(manifestFor(definition), null, 2) + "\n");
      let bytesTotal = 0;
      for (const bytes of files.values()) {
        bytesTotal += bytes.length;
        if (bytes.length > limits.maxFileBytes || bytesTotal > limits.maxTotalBytes) throw new GalleryError(503, "Injected template size limit");
      }
      await sweepAbandonedStages(owner).catch((error: unknown) => console.warn("[app-gallery] abandoned staging not cleared", error instanceof Error ? error.name : "UnknownError"));
      const stage = await createPrivateStage(owner);
      const directories: PinnedDirectory[] = [];
      try {
        const prepared: { path: string; name: string }[] = [];
        for (const [path, bytes] of files) prepared.push({ path, name: await stage.write(bytes) });
        const manifestName = await stage.write(manifest);
        apps ??= await owner.ensureChild("apps");
        // The record says a copy is under way before its folder exists, and names that folder as
        // soon as it does. A copy that stops anywhere before its manifest is then recognisably
        // the gallery's own (recoverIncompleteCopy), not a name conflict for every later install.
        const recordBefore = await readGalleryInstallRecord(owner, definition.id);
        const copying = { id: definition.id, state: "copying" as const, at: new Date().toISOString() };
        await writeGalleryInstallRecord(owner, copying);
        let destination: PinnedDirectory;
        try { destination = await apps.createChild(definition.id); }
        catch (error) {
          // No folder was created here: the record says again what it said before.
          await (recordBefore ? writeGalleryInstallRecord(owner, recordBefore) : removeGalleryInstallRecord(owner, definition.id))
            .catch((cleanupError: unknown) => console.warn("[app-gallery] starter record not restored", cleanupError instanceof Error ? cleanupError.name : "UnknownError"));
          if (!isFsError(error, "EEXIST")) throw error;
          const concurrent = await existing(apps, definition.id);
          if (concurrent) return concurrent;
          throw new GalleryError(409, "An incomplete app already occupies this folder");
        }
        directories.push(destination);
        const unfinished = { ...copying, ...await destination.identity() };
        await writeGalleryInstallRecord(owner, unfinished);
        // Request-scoped directory capabilities, bounded by template entry/depth limits.
        const parents = new Map<string, PinnedDirectory>([["", destination]]);
        for (const file of prepared) {
          const segments = file.path.split("/");
          const name = segments.pop()!;
          let prefix = "", parent = destination;
          for (const segment of segments) {
            prefix = prefix ? `${prefix}/${segment}` : segment;
            let child = parents.get(prefix);
            if (!child) { child = await parent.ensureChild(segment); directories.push(child); parents.set(prefix, child); }
            parent = child;
          }
          await stage.publish(file.name, parent, name);
        }
        // Refuse publication if the visible folder was replaced; never remove uncertain visible files.
        const current = await apps.child(definition.id);
        try {
          const a = await current.identity(), b = await destination.identity();
          if (a.dev !== b.dev || a.ino !== b.ino) throw new GalleryError(409, "App folder changed during installation");
        } finally { await current.close(); }
        const boundOwner = await pinDirectory(home);
        try {
          const a = await boundOwner.identity(), b = await owner.identity();
          if (a.dev !== b.dev || a.ino !== b.ino) throw new GalleryError(409, "Owner home changed during installation");
        } finally { await boundOwner.close(); }
        const boundApps = await owner.child("apps");
        try {
          const a = await boundApps.identity(), b = await apps.identity();
          if (a.dev !== b.dev || a.ino !== b.ino) throw new GalleryError(409, "App root changed during installation");
        } finally { await boundApps.close(); }
        for (const [prefix, expected] of parents) {
          if (!prefix) continue;
          const segments = prefix.split("/"); const name = segments.pop()!;
          const bound = await parents.get(segments.join("/"))!.child(name);
          try {
            const a = await bound.identity(), b = await expected.identity();
            if (a.dev !== b.dev || a.ino !== b.ino) throw new GalleryError(409, "App directory changed during installation");
          } finally { await bound.close(); }
        }
        const finalIndex = await indexOwnerApps(apps, await resolveActiveDesignId(home));
        if (finalIndex.unavailable || finalIndex.entries.has(definition.id)) throw new GalleryError(409, "Owner app changed before publication");
        // The caller's last word: only the record and the manifest are written after it.
        if (beforeVisible) {
          try { await beforeVisible(); }
          catch (error) { refused = true; throw error; }
        }
        // Recorded before the app is visible, so a published starter always has its record.
        // It keeps the folder's identity: a stop before the manifest is still recoverable.
        await writeGalleryInstallRecord(owner, { id: definition.id, state: "installed", at: new Date().toISOString(), dev: unfinished.dev, ino: unfinished.ino });
        try { await stage.publish(manifestName, destination, "matrix.json"); }
        catch (error) {
          // Not published: it is an unfinished copy again, never a verified starter.
          await writeGalleryInstallRecord(owner, unfinished).catch((cleanupError: unknown) => console.warn("[app-gallery] starter record not reset", cleanupError instanceof Error ? cleanupError.name : "UnknownError"));
          throw error;
        }
        return { status: "installed", slug: definition.id, name: definition.name, path: `apps/${definition.id}` };
      } finally {
        const closed = await Promise.allSettled(directories.reverse().map(directory => directory.close()));
        for (const result of closed) if (result.status === "rejected") console.warn("[app-gallery] Failed to close app directory", result.reason);
        await stage.release();
      }
    } catch (error) {
      // The record still says "copying" and names the folder, so this takes out exactly that copy.
      // When it cannot, the next install of this starter (or recoverIncomplete) does.
      if (refused && apps) await recoverIncompleteCopy(owner, apps, definition.id).catch((cleanupError: unknown) => console.warn("[app-gallery] refused copy not cleared", cleanupError instanceof Error ? cleanupError.name : "UnknownError"));
      throw error;
    } finally { try { await apps?.close(); } finally { await owner.close(); } }
  }
  async function isVerifiedStarter(id: string): Promise<boolean> {
    if (!IdSchema.safeParse(id).success || !(await catalog()).apps.some(app => app.id === id)) return false;
    const absent = (error: unknown) => ["ENOENT", "ENOTDIR", "ELOOP"].some(code => isFsError(error, code));
    let owner: PinnedDirectory;
    try { owner = await pinDirectory(home); }
    catch (error) { if (absent(error)) return false; throw error; }
    try {
      if ((await readGalleryInstallRecord(owner, id))?.state !== "installed") return false;
      const directories: PinnedDirectory[] = [];
      try {
        directories.push(await owner.child("apps"));
        directories.push(await directories[0]!.child(id));
        return isGalleryManifest(id, JSON.parse((await directories[1]!.readFile("matrix.json", 32_768)).toString("utf8")));
      } catch (error) {
        if (absent(error) || isOwnerFileUnavailable(error) || error instanceof GalleryFileError || error instanceof SyntaxError) return false;
        throw error;
      } finally { for (const directory of directories.reverse()) await directory.close(); }
    } finally { await owner.close(); }
  }
  return {
    isVerifiedStarter,
    async recoverIncomplete(id) {
      if (!IdSchema.safeParse(id).success || !(await catalog()).apps.some(app => app.id === id)) return false;
      return withOwnerFileMutation(home, async () => {
        const owner = await pinDirectory(home);
        let apps: PinnedDirectory | undefined;
        try {
          try { apps = await owner.child("apps"); }
          catch (error) { if (isFsError(error, "ENOENT")) return false; throw error; }
          return await recoverIncompleteCopy(owner, apps, id);
        } finally { try { await apps?.close(); } finally { await owner.close(); } }
      });
    },
    async list() {
      const definitions = (await catalog()).apps;
      const owner = await pinDirectory(home);
      let apps: PinnedDirectory | undefined;
      try {
        try { apps = await owner.child("apps"); }
        catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
        const index = apps ? await indexOwnerApps(apps, await resolveActiveDesignId(home)) : null;
        const result: GalleryAppListing[] = [];
        for (const definition of definitions) {
          const installed = index?.unavailable ? null : index?.entries.has(definition.id) ? index.entries.get(definition.id) : apps ? await existing(apps, definition.id) : null;
          result.push({ ...definition, installed: Boolean(installed), ...(installed ? { installedName: installed.name, launchPath: installed.path } : {}) });
        }
        return result;
      } finally { try { await apps?.close(); } finally { await owner.close(); } }
    },
    async install(id, options) {
      if (!IdSchema.safeParse(id).success) throw new GalleryError(400, "Invalid app id");
      const definition = (await catalog()).apps.find(app => app.id === id);
      if (!definition) throw new GalleryError(404, "App not found");
      const pending = inFlight.get(id);
      if (pending) {
        await pending;
        const entry = (await this.list()).find(app => app.id === id);
        if (!entry?.installed) throw new GalleryError(409, "App changed during installation");
        return { status: "already_installed", slug: id, name: entry.installedName!, path: entry.launchPath! };
      }
      if (inFlight.size >= 2) throw new GalleryError(503, "Gallery is busy");
      const job = withOwnerFileMutation(home, async () => {
        await options?.authorize?.();
        return installDefinition(definition, options?.beforeVisible);
      });
      inFlight.set(id, job);
      try { return await job; } finally { inFlight.delete(id); }
    },
  };
}
