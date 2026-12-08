import { createHash, randomBytes, randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { APP_OS_SCOPES, type AppOsScope } from "@matrix-os/contracts/app-os";
import {
  INSTALLED_VIEW_ID_PATTERN, MAX_VIEW_CONTRIBUTIONS, VIEW_INSTALL_PREVIEW_TTL_MS, VIEW_UNDO_TTL_MS, ViewContributionSchema,
  type ViewId, type ViewInstallPreview, type ViewInstallResult, type ViewUninstallResult,
} from "@matrix-os/contracts/view-registry";
import { contributedViewIds, declaresView, installedViewId } from "./installed.js";
import { listUniqueAppManifests, MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";
import { AppManifestSchema, SAFE_SLUG } from "../app-runtime/manifest-schema.js";
import { invalidateAppIndexCache } from "../app-runtime/app-index.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { resolveWithinHome } from "../path-security.js";
import { fetchGitViewSource, GitFetchError, type GitFetchResult } from "./git-fetch.js";
import {
  createKeyedLock, hashInstalledFiles, hasLocalChanges, listUndo, MAX_PREBUILT_FILES, readInstalledRecord,
  readUndoRecord, recoverAppsDir, recoverInterruptedUpdates, removeUndo, sweepStaging, writeInstalledRecord, writeUndoRecord,
  type UndoRecord,
} from "./install-store.js";

/** views.install.preview's own API deadline (Codex P1): longer than the clone's 45 s, within the SDK's 60 s maximum. */
export const VIEW_PREVIEW_DEADLINE_MS = 55_000;
const STAGING_MAX_AGE_MS = 15 * 60 * 1000;
const MAX_PREVIEWS = 16;
const MAX_UNDO = 32;
const UNDO_DIR = "system/view-trash";
const MAX_MANIFEST_BYTES = 64 * 1024;
const SWEEP_MS = 60_000;

export type ViewInstallErrorCode = "invalid" | "refused" | "not_prebuilt" | "conflict" | "expired" | "busy" | "too_large" | "unavailable";
export class ViewInstallError extends Error {
  constructor(readonly code: ViewInstallErrorCode) {
    super(`View install ${code}`);
    this.name = "ViewInstallError";
  }
}

type ViewListChanged = (views: readonly ViewId[]) => void;

interface StagingReservation { path: string | null }

interface Preview {
  reservation: StagingReservation;
  public: ViewInstallPreview;
  fetched: GitFetchResult;
  /** The prebuilt output inside the clone (prebuilt-only installs: no build step runs anywhere). */
  outputDir: string;
  manifest: Record<string, unknown>;
  declared: AppOsScope[];
  git: string;
  expiresAt: number;
}

/** Every regular file under `dir`, sorted; a symlink, device or anything else refuses the source. */
async function listPrebuilt(dir: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (rel: string) => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      // A static repo's root is its output; its git metadata is never installed.
      if (!rel && entry.name === ".git") continue;
      if (entry.isSymbolicLink()) throw new ViewInstallError("refused");
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        files.push(path);
        if (files.length > MAX_PREBUILT_FILES) throw new ViewInstallError("too_large");
      } else throw new ViewInstallError("refused");
    }
  };
  await walk("");
  return files.sort();
}

/** SHA-256 over every prebuilt file's path and bytes: what is installed is exactly what was previewed. */
async function digestOf(dir: string, files: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file}\0`);
    hash.update(await readFile(join(dir, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function isMissing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

const pickString = (value: unknown, max: number) => typeof value === "string" ? value.slice(0, max) : undefined;

/**
 * The manifest written for an installed view: only fields the installer
 * vouches for, never the repository's own trust, scope, visibility or
 * runtime claims. `installed_from` is App OS's imported-provenance marker
 * (app-os/trust.ts), so an installed view is never first-party, whatever the
 * repository says. Codex P0: copying the repo's `listingTrust` let a Git view
 * declare itself first-party.
 */
export function installedManifest(
  repo: Record<string, unknown>,
  stamp: { views: unknown[]; scopes: readonly string[]; git: string; commit: string; digest: string },
): Record<string, unknown> {
  const manifest: Record<string, unknown> = {
    name: pickString(repo.name, 64),
    slug: pickString(repo.slug, 64),
    version: pickString(repo.version, 32),
    runtime: "static",
    runtimeVersion: pickString(repo.runtimeVersion, 32) ?? "^1.0.0",
    permissions: [...stamp.scopes],
    contributes: { views: stamp.views },
    installed_from: { kind: "git", git: stamp.git, commit: stamp.commit, digest: stamp.digest },
  };
  for (const [key, max] of [["description", 280], ["author", 64], ["category", 32], ["icon", 48]] as const) {
    const value = pickString(repo[key], max);
    if (value) manifest[key] = value;
  }
  // Themes the repo contributes stay (each is validated where it is read); nothing else under contributes.
  const themes = (repo.contributes as { themes?: unknown } | undefined)?.themes;
  if (Array.isArray(themes)) (manifest.contributes as Record<string, unknown>).themes = themes.slice(0, 16);
  return manifest;
}

/** Where an installed view came from; also reads the older `source` field, so earlier installs stay updatable. */
function installedSource(manifest: Record<string, unknown>): { git: string; commit: string | null } | null {
  const raw = (manifest.installed_from ?? manifest.source) as { git?: unknown; commit?: unknown } | undefined;
  if (!raw || typeof raw.git !== "string") return null;
  return { git: raw.git, commit: typeof raw.commit === "string" && /^[0-9a-f]{40}$/.test(raw.commit) ? raw.commit : null };
}

/**
 * Prebuilt-only installs of sandboxed views from Git (spec 2773 B5, coordinator
 * default until the isolated build user exists): the repo must commit its
 * build output; no install or build command runs. The installed app is
 * `runtime: "static"` with only the scopes the owner left on, so App OS
 * enforces exactly those; risky ones still ask at first use.
 */
export function createViewInstaller(options: {
  homePath: string;
  fetch?: (source: { git: string; ref?: string }, onStagingDirectory: (path: string) => void) => Promise<GitFetchResult>;
  now?: () => number;
  maxPreviews?: number;
  /** Where clones go; swept after a crash. Default: <tmp>/matrix-view-staging. */
  stagingRoot?: string;
}) {
  const stagingRoot = options.stagingRoot ?? join(tmpdir(), "matrix-view-staging");
  const fetchSource = options.fetch ?? ((source, onStagingDirectory) => fetchGitViewSource(source, {
    tempRoot: stagingRoot, onStagingDirectory,
  }));
  const now = options.now ?? Date.now;
  const maxPreviews = Math.min(options.maxPreviews ?? MAX_PREVIEWS, MAX_PREVIEWS);
  const previews = new Map<string, Preview>();
  // Capacity and ownership span the clone, preview, commit, and final cleanup.
  const reservations = new Set<StagingReservation>();
  const inUse = (path: string) => {
    const absolute = resolve(path);
    for (const reservation of reservations) if (reservation.path === absolute) return true;
    return false;
  };
  let closed = false;
  const withAppLock = createKeyedLock();
  const appsDir = resolveWithinHome(options.homePath, "apps");

  /** An installed app at `slug`: a view installed from Git can be updated; anything else is a conflict. */
  async function readInstalled(slug: string): Promise<{ version: string; commit: string | null; granted: string[]; views: ViewId[] } | null> {
    if (!appsDir || !SAFE_SLUG.test(slug)) throw new ViewInstallError("invalid");
    const dir = join(appsDir, slug);
    const stat = await lstat(dir).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ViewInstallError("conflict");
    const file = await readBoundedJsonFileWithIdentity(join(dir, "matrix.json"), MAX_APP_MANIFEST_BYTES);
    if (!file?.value || typeof file.value !== "object" || Array.isArray(file.value)) throw new ViewInstallError("conflict");
    const manifest = file.value as Record<string, unknown>;
    // Only a view this installer put there; never replace an app the owner or the agent built.
    const source = installedSource(manifest);
    if (!source) throw new ViewInstallError("conflict");
    return {
      version: typeof manifest.version === "string" ? manifest.version.slice(0, 32) : "",
      commit: source.commit,
      views: contributedViewIds(slug, manifest.contributes),
      granted: Array.isArray(manifest.permissions) ? manifest.permissions.filter((scope): scope is string => typeof scope === "string") : [],
    };
  }

  async function release(reservation: StagingReservation, fetched?: GitFetchResult): Promise<void> {
    try { await fetched?.cleanup(); }
    finally { reservations.delete(reservation); }
  }

  const drop = async (id: string) => {
    const preview = previews.get(id);
    previews.delete(id);
    if (preview) await release(preview.reservation, preview.fetched);
  };
  const undoRoot = resolveWithinHome(options.homePath, UNDO_DIR);
  const withUndoLock = createKeyedLock(1);
  async function reserveUndo(root: string, app: string, stagingId?: string): Promise<UndoRecord> {
    return withUndoLock(root, async () => {
      if ((await listUndo(root)).records.length >= MAX_UNDO) throw new ViewInstallError("busy");
      await mkdir(root, { recursive: true });
      const token = `vun_${randomBytes(12).toString("hex")}`;
      const record = { token, app, path: join(root, `${token}-${app}`), expiresAt: now() + VIEW_UNDO_TTL_MS, stagingId };
      await writeUndoRecord(root, record);
      return record;
    });
  }
  /**
   * Expired uninstalls, by their persisted record (Codex P1: a restart lost the
   * in-memory token, and the moved folder's old mtime made it look expired at
   * once). A moved folder with no record (from before records) is judged by its
   * mtime. Symlinks and stray names are left alone.
   */
  const sweepUndo = async () => {
    if (!undoRoot) return;
    const { records, orphans } = await listUndo(undoRoot);
    for (const record of records) if (record.expiresAt <= now()) await removeUndo(undoRoot, record);
    for (const path of orphans) {
      const stat = await lstat(path).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
      if (stat && stat.isDirectory() && !stat.isSymbolicLink() && stat.mtimeMs + VIEW_UNDO_TTL_MS <= now()) await rm(path, { recursive: true, force: true });
    }
  };
  const sweep = async () => {
    for (const [id, preview] of [...previews]) if (preview.expiresAt <= now()) await drop(id);
    await sweepUndo();
  };
  /** Startup: finish or undo a swap a crash interrupted, remove leftover clones and expired uninstalls. */
  const ready = (async () => {
    if (appsDir && undoRoot) await recoverInterruptedUpdates(appsDir, undoRoot);
    if (appsDir) await recoverAppsDir(appsDir);
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    await sweepStaging(stagingRoot, now(), STAGING_MAX_AGE_MS, inUse);
    await sweepUndo();
  })().catch((error: unknown) => {
    console.warn("[views] install recovery failed", error instanceof Error ? error.name : "UnknownError");
  });
  let recurringSweep: Promise<void> | null = null;
  const timer = setInterval(() => {
    recurringSweep ??= ready.then(async () => {
      await sweep();
      await sweepStaging(stagingRoot, now(), STAGING_MAX_AGE_MS, inUse);
    }).catch((error: unknown) => {
      console.warn("[views] preview sweep failed", error instanceof Error ? error.name : "UnknownError");
    }).finally(() => { recurringSweep = null; });
  }, SWEEP_MS);
  timer.unref?.();

  async function preview(source: { git: string; ref?: string }): Promise<ViewInstallPreview> {
    await ready;
    await sweep();
    if (closed) throw new ViewInstallError("unavailable");
    if (reservations.size >= maxPreviews) throw new ViewInstallError("busy");
    const reservation: StagingReservation = { path: null };
    reservations.add(reservation);
    let fetched: GitFetchResult | undefined;
    try {
      fetched = await fetchSource(source, (path) => { reservation.path = resolve(path); });
      reservation.path ??= resolve(dirname(fetched.dir));
      return await describePreview(source, fetched, reservation);
    } catch (error: unknown) {
      await release(reservation, fetched);
      if (error instanceof GitFetchError) throw new ViewInstallError(error.code === "refused" ? "refused" : error.code === "too_large" ? "too_large" : "unavailable");
      if (error instanceof SyntaxError) throw new ViewInstallError("invalid");
      throw error;
    }
  }

  async function describePreview(
    source: { git: string; ref?: string }, fetched: GitFetchResult, reservation: StagingReservation,
  ): Promise<ViewInstallPreview> {
    const manifestPath = join(fetched.dir, "matrix.json");
    const stat = await lstat(manifestPath).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
    if (!stat || !stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw new ViewInstallError("invalid");
    const raw: unknown = JSON.parse(await readFile(manifestPath, "utf8"));
    const parsed = AppManifestSchema.safeParse(raw);
    if (!parsed.success || !raw || typeof raw !== "object") throw new ViewInstallError("invalid");
    const manifest = raw as Record<string, unknown>;
    const views = (manifest.contributes as { views?: unknown } | undefined)?.views;
    if (!Array.isArray(views) || views.length === 0 || views.length > MAX_VIEW_CONTRIBUTIONS) throw new ViewInstallError("invalid");
    const contributions = views.map((view) => ViewContributionSchema.safeParse(view));
    if (contributions.some((c) => !c.success)) throw new ViewInstallError("invalid");
    // The prebuilt output: build.output for vite apps, the repo root for static ones.
    const output = parsed.data.runtime === "static" ? "" : parsed.data.build?.output ?? "dist";
    if (output && (!/^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,63}$/.test(output) || output.split("/").includes(".."))) throw new ViewInstallError("invalid");
    const outputDir = output ? join(fetched.dir, output) : fetched.dir;
    const outStat = await lstat(outputDir).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
    if (!outStat || !outStat.isDirectory() || outStat.isSymbolicLink()) throw new ViewInstallError("not_prebuilt");
    const files = await listPrebuilt(outputDir);
    for (const c of contributions) {
      const entry = c.data!.entry;
      const inOutput = output && entry.startsWith(`${output}/`) ? entry.slice(output.length + 1) : entry;
      if (!files.includes(posix.normalize(inOutput))) throw new ViewInstallError("not_prebuilt");
    }
    const declared = parsed.data.permissions.filter((scope): scope is AppOsScope => Object.hasOwn(APP_OS_SCOPES, scope));
    const installed = await readInstalled(parsed.data.slug);
    const id = `vip_${randomBytes(18).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "").padEnd(24, "0").slice(0, 24)}`;
    const expiresAt = now() + VIEW_INSTALL_PREVIEW_TTL_MS;
    const result: ViewInstallPreview = {
      previewId: id, expiresAt: new Date(expiresAt).toISOString(),
      app: parsed.data.slug, title: parsed.data.name.slice(0, 64), publisher: (parsed.data.author ?? parsed.data.slug).slice(0, 64),
      version: parsed.data.version.slice(0, 32), sha: fetched.sha, digest: await digestOf(outputDir, files),
      views: contributions.map((c) => ({ id: installedViewId(parsed.data.slug, c.data!.id), title: c.data!.title })),
      permissions: declared.map((scope) => ({
        scope, title: APP_OS_SCOPES[scope].title, risky: APP_OS_SCOPES[scope].tier === "risky",
        ...(installed ? { granted: installed.granted.includes(scope) } : {}),
      })),
      ...(installed ? { update: { fromVersion: installed.version, fromCommit: installed.commit } } : {}),
    };
    if (closed) throw new ViewInstallError("unavailable");
    previews.set(id, { reservation, public: result, fetched, outputDir, manifest, declared, expiresAt, git: source.git });
    return result;
  }

  async function commit(previewId: string, scopes: readonly string[], changed?: ViewListChanged): Promise<ViewInstallResult> {
    const preview = previews.get(previewId);
    if (!preview || preview.expiresAt <= now()) {
      if (preview) await drop(previewId);
      throw new ViewInstallError("expired");
    }
    // Only scopes the view declared; anything else is a bad request, never a silent grant.
    if (scopes.some((scope) => !preview.declared.includes(scope as AppOsScope))) throw new ViewInstallError("invalid");
    previews.delete(previewId);
    try { return await withAppLock(preview.public.app, () => commitLocked(preview, scopes, changed)); }
    finally { await release(preview.reservation, preview.fetched); }
  }

  async function commitLocked(preview: Preview, scopes: readonly string[], changed?: ViewListChanged): Promise<ViewInstallResult> {
    if (!appsDir || !SAFE_SLUG.test(preview.public.app)) throw new ViewInstallError("invalid");
    const files = await listPrebuilt(preview.outputDir);
    if ((await digestOf(preview.outputDir, files)) !== preview.public.digest) throw new ViewInstallError("refused");
    const target = join(appsDir, preview.public.app);
    const exists = await lstat(target).then(() => true, (error: unknown) => { if (isMissing(error)) return false; throw error; });
    // A fresh install needs an empty slot; an update needs the version it previewed to still be there.
    if (exists !== Boolean(preview.public.update)) throw new ViewInstallError("conflict");
    const current = exists ? await readInstalled(preview.public.app) : null;
    if (exists && (!current || current.commit !== preview.public.update!.fromCommit)) throw new ViewInstallError("conflict");
    const stagingId = randomUUID();
    const staging = join(appsDir, `.${preview.public.app}.installing-${stagingId}`);
    await mkdir(appsDir, { recursive: true });
    try {
      await mkdir(staging);
      for (const file of files) {
        // The installed manifest is written below; a static repo's own matrix.json is its source.
        if (file === "matrix.json") continue;
        await mkdir(join(staging, posix.dirname(file)), { recursive: true });
        await cp(join(preview.outputDir, file), join(staging, file), { errorOnExist: true, force: false, dereference: false });
      }
      const output = preview.manifest.runtime === "static" ? "" : ((preview.manifest.build as { output?: string } | undefined)?.output ?? "dist");
      const views = ((preview.manifest.contributes as { views: { entry: string }[] }).views).map((view) => ({
        ...view, entry: output && view.entry.startsWith(`${output}/`) ? view.entry.slice(output.length + 1) : view.entry,
      }));
      const installed = installedManifest(preview.manifest, {
        views, scopes, git: preview.git, commit: preview.public.sha, digest: preview.public.digest,
      });
      await writeFile(join(staging, "matrix.json"), `${JSON.stringify(installed, null, 2)}\n`, { flag: "wx" });
      const hashes = await hashInstalledFiles(staging);
      if (!hashes) throw new ViewInstallError("too_large");
      await writeInstalledRecord(staging, hashes, preview.public.digest);
      if (exists) {
        await replaceInstalled(preview.public.app, target, staging, stagingId);
      } else {
        await rename(staging, target);
      }
    } catch (error: unknown) {
      await rm(staging, { recursive: true, force: true });
      if ((error as NodeJS.ErrnoException).code === "ENOTEMPTY" || (error as NodeJS.ErrnoException).code === "EEXIST") throw new ViewInstallError("conflict");
      throw error;
    }
    invalidateAppIndexCache();
    const views = preview.public.views.map((view) => view.id);
    changed?.([...views, ...(current?.views ?? [])]);
    return { app: preview.public.app, views, sha: preview.public.sha, scopes: [...scopes] };
  }

  async function replaceInstalled(app: string, target: string, staging: string, stagingId: string): Promise<void> {
    if (!undoRoot) throw new ViewInstallError("unavailable");
    const expected = await readInstalledRecord(target);
    if (!expected || await hasLocalChanges(target, expected)) throw new ViewInstallError("conflict");
    const backup = await reserveUndo(undoRoot, app, stagingId);
    let moved = false;
    try {
      await rename(target, backup.path);
      moved = true;
      // Check the actual directory displaced by the swap. Keep it through the
      // Undo window because a writer may still have an open descriptor to it.
      if (await hasLocalChanges(backup.path, expected)) throw new ViewInstallError("conflict");
      await rename(staging, target);
    } catch (error: unknown) {
      if (moved) await rename(backup.path, target);
      await rm(join(undoRoot, `${backup.token}.json`), { force: true });
      throw error;
    }
  }

  /** Moves a view's app (one this installer put there) aside for 10 minutes. */
  async function uninstall(viewId: string, changed?: ViewListChanged): Promise<ViewUninstallResult> {
    if (!appsDir || !undoRoot) throw new ViewInstallError("unavailable");
    await ready;
    await sweepUndo();
    const match = INSTALLED_VIEW_ID_PATTERN.exec(viewId);
    if (!match) throw new ViewInstallError("invalid");
    const apps = await listUniqueAppManifests(appsDir);
    const app = apps.find((entry) => entry.slug === match[1] && declaresView(entry.manifest, match[2]!));
    if (!app) throw new ViewInstallError("expired");
    const root = undoRoot;
    return withAppLock(app.slug, async () => {
      // Only remove an app put there by this installer, using the manifest
      // protected by the same lock as its move.
      const current = await readInstalled(app.slug).catch((error: unknown) => {
        if (error instanceof ViewInstallError && error.code === "conflict") throw new ViewInstallError("refused");
        throw error;
      });
      if (!current?.views.includes(viewId)) throw new ViewInstallError("expired");
      // The record first: a crash after it but before the move leaves a record the sweep removes, never a lost view.
      const record = await reserveUndo(root, app.slug);
      await rename(join(appsDir, app.slug), record.path);
      invalidateAppIndexCache();
      changed?.(current.views);
      return { view: viewId, app: app.slug, undo: { token: record.token, expiresAt: new Date(record.expiresAt).toISOString() } };
    });
  }

  async function undo(token: string, changed?: ViewListChanged): Promise<{ app: string }> {
    await ready;
    const record = undoRoot ? await readUndoRecord(undoRoot, token) : null;
    if (!record || record.expiresAt <= now() || !appsDir || !undoRoot) throw new ViewInstallError("expired");
    const root = undoRoot;
    return withAppLock(record.app, async () => {
      const target = join(appsDir, record.app);
      if (await lstat(target).then(() => true, (error: unknown) => { if (isMissing(error)) return false; throw error; })) throw new ViewInstallError("conflict");
      try { await rename(record.path, target); }
      catch (error: unknown) {
        if (isMissing(error)) throw new ViewInstallError("expired");
        throw error;
      }
      await rm(join(root, `${token}.json`), { force: true });
      invalidateAppIndexCache();
      if (changed) {
        const restored = await readInstalled(record.app).catch((error: unknown) => {
          console.warn("[views] restored manifest unavailable", error instanceof Error ? error.name : "UnknownError");
          return null;
        });
        if (restored) changed(restored.views);
      }
      return { app: record.app };
    });
  }

  return {
    preview,
    commit,
    uninstall,
    undo,
    /** Resolves when startup recovery has run (tests, and the first call of each operation). */
    ready: () => ready,
    async close() {
      closed = true;
      clearInterval(timer);
      await recurringSweep;
      await Promise.all([...previews.keys()].map(drop));
    },
  };
}
