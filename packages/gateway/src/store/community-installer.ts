import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { StoreError, type StoreSignedArtifact } from "@matrix-os/contracts/store";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { AppManifestSchema } from "../app-runtime/manifest-schema.js";
import { AppManifestSchema as OwnerAppManifestSchema } from "../app-manifest.js";
import type { AppRegistry } from "../app-db-registry.js";
import { normalizeAppStorageSlug } from "../app-db-types.js";
import type { VerifiedFile } from "./artifact-verify.js";
import { enterStage } from "./staging.js";

/** The trust tier stamped on every community Store install. Never a trusted tier. */
export const STORE_COMMUNITY_TRUST = "community";
const PolicySchema = z.object({ apps: z.record(z.string(), z.object({ services: z.record(z.string(), z.array(z.string())) }).loose()) }).loose();

/** The app capability reader rejects a larger policy file, so a write never makes it larger. */
const MAX_POLICY_BYTES = 65_536;

/** tmp + rename; the temporary file is removed when the write or the rename fails. */
async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(tmp, text, { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
    renamed = true;
  } finally {
    if (!renamed) await rm(tmp, { force: true });
  }
}

function serializePolicy(policy: z.infer<typeof PolicySchema>): string {
  const text = JSON.stringify(policy, null, 2) + "\n";
  if (Buffer.byteLength(text) > MAX_POLICY_BYTES) throw new StoreError("busy");
  return text;
}

export async function pathExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

/** The owner database's app registry, as far as the Store uses it (null: no owner database). */
export type StoreAppRegistry = Pick<AppRegistry, "register">;

const MAX_APP_TABLES = 64;
/** The same `storage` shape the gateway provisions lazily from an installed manifest. */
const StorageManifestSchema = z.object({ storage: OwnerAppManifestSchema.shape.storage }).loose();

/**
 * Creates (or migrates: new tables and columns are added, nothing is dropped) the tables an app's
 * manifest declares, in the owner database, before the app is published. It resolves only once
 * they exist, so progress is reported after the fact. An app that declares no tables needs none.
 * One that does is not installed on a computer without an owner database (`unavailable`): its
 * tables could never exist there. Callers first check that the slug is not another listing's.
 */
export async function provisionStoreAppTables(registry: StoreAppRegistry | null | undefined, app: { slug: string; name: string; version: string; manifest: Record<string, unknown> }): Promise<void> {
  const parsed = StorageManifestSchema.safeParse(app.manifest);
  if (!parsed.success) throw new StoreError("incompatible", parsed.error);
  const tables = parsed.data.storage?.tables ?? {};
  const count = Object.keys(tables).length;
  if (count === 0) return;
  if (count > MAX_APP_TABLES) throw new StoreError("incompatible");
  if (!registry) throw new StoreError("unavailable");
  try { await registry.register({ slug: normalizeAppStorageSlug(app.slug), name: app.name, version: app.version, tables }); }
  catch (error) { throw new StoreError("unavailable", error); }
}

/**
 * R-IN-7: grants name only the listing's declared, unskipped services and actions, under this
 * app's slug. Other apps' entries (owner hand edits) are preserved; the write is tmp + rename.
 */
/**
 * Reads one app's live grant entry: what an update compares against, and what a failed install
 * puts back exactly. null means the app has no entry.
 */
export async function readCapabilityGrant(homePath: string, slug: string): Promise<{ services: Record<string, string[]> } | null> {
  try {
    const policy = PolicySchema.parse(JSON.parse(await readFile(join(homePath, "system/app-capabilities.json"), "utf8")));
    const entry = policy.apps[slug];
    return entry ? { services: entry.services } : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error instanceof StoreError ? error : new StoreError("unavailable", error);
  }
}

/** Puts one app's previous grant entry back (or removes it). Callers hold withOwnerFileMutation(homePath). */
export async function restoreCapabilityGrant(homePath: string, slug: string, previous: { services: Record<string, string[]> } | null): Promise<void> {
  const path = join(homePath, "system/app-capabilities.json");
  const policy = PolicySchema.parse(JSON.parse(await readFile(path, "utf8")));
  const apps = { ...policy.apps };
  if (previous) apps[slug] = previous; else delete apps[slug];
  await writeAtomic(path, serializePolicy({ ...policy, apps }));
}

/** Callers hold withOwnerFileMutation(homePath): the read and the replace are one critical section. */
export async function writeCapabilityGrants(homePath: string, slug: string, capabilities: StoreSignedArtifact["capabilities"], skipped: readonly string[]): Promise<void> {
  const path = join(homePath, "system/app-capabilities.json");
  const skip = new Set(skipped);
  const services = Object.fromEntries(capabilities.filter(c => !skip.has(c.id) && c.actions.length > 0).map(c => [c.id, [...c.actions]]));
  let policy: z.infer<typeof PolicySchema> = { apps: {} };
  try {
    const raw = await readFile(path, "utf8");
    if (Buffer.byteLength(raw) > MAX_POLICY_BYTES) throw new StoreError("unavailable");
    policy = PolicySchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error instanceof StoreError ? error : new StoreError("unavailable", error);
  }
  const apps = { ...policy.apps, [slug]: { services } };
  if (Object.keys(apps).length > 100) throw new StoreError("busy");
  const text = serializePolicy({ ...policy, apps });
  await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, text);
}

/** Per-file hashes of what the Store installed, kept outside the app folder (R-MY-5 edit detection). */
export function installRecordPath(homePath: string, slug: string): string {
  return join(homePath, "data/store-installs", `${slug}.json`);
}

/** `capabilities` holds only what was granted (skipped services excluded); `files` includes matrix.json. */
export interface InstallRecord { listingId: string; versionId: string; version: string; capabilities: StoreSignedArtifact["capabilities"]; files: Record<string, string> }

async function readRecordFile(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/**
 * An app's data (its database namespace, its grant) is keyed by its slug and is kept when the app
 * is uninstalled; the install record is kept with it as the evidence of whose data that is. So a
 * slug with a record belongs to that record's listing: another listing with the same slug would
 * open the first app's data, and is refused (`conflict`). A record that cannot be read still holds
 * its slug. Callers hold withOwnerFileMutation(homePath).
 */
export async function assertSlugNotHeldByAnotherListing(homePath: string, slug: string, listingId: string): Promise<void> {
  const raw = await readRecordFile(installRecordPath(homePath, slug));
  if (raw === null) return;
  let holder: unknown;
  try { holder = (JSON.parse(raw) as { listingId?: unknown } | null)?.listingId; }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new StoreError("conflict", error);
  }
  if (holder !== listingId) throw new StoreError("conflict");
}

async function writeInstallRecord(homePath: string, slug: string, record: InstallRecord): Promise<void> {
  const path = installRecordPath(homePath, slug);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeAtomic(path, JSON.stringify(record));
}

/** Each step is reported after it happened: "tables" means the app's tables exist (or it has none). */
export type InstallProgress = (step: "verified" | "staged" | "tables" | "grants" | "published") => void;

/**
 * Community install (R-IN-9b steps 3-8): stage privately in data/store-staging/install-<id>,
 * stamp installed_from, write grants, then publish by renaming the staged folder into apps/<slug>
 * last. A failure before publish leaves only private staging (removed here, or by the sweeper).
 */
/** An update's replacement step: moves the old app aside and returns how to put it back. */
export type ReplaceExisting = (target: string) => Promise<() => Promise<void>>;

export type CapabilityGrant = { services: Record<string, string[]> };

/**
 * Decides what the app is granted from its live grant (null: no entry), read under the owner-file
 * lock. It runs before anything is changed, so a refusal (a StoreError) leaves the app, its grant
 * and its record as they were. Without one, the grant is the declared access minus `skipped`.
 */
export type DecideGrant = (live: CapabilityGrant | null) => StoreSignedArtifact["capabilities"];

export async function installCommunityApp(options: { homePath: string; signed: StoreSignedArtifact; files: VerifiedFile[]; manifest: Record<string, unknown>; skipped: readonly string[]; jobId: string; onProgress?: InstallProgress; replaceExisting?: ReplaceExisting; decideGrant?: DecideGrant; tables?: StoreAppRegistry | null }): Promise<{ path: string; slug: string }> {
  const { homePath, signed } = options;
  const slug = signed.slug;
  const stagingRoot = join(homePath, "data/store-staging/installs");
  const stage = join(stagingRoot, options.jobId);
  const target = join(homePath, "apps", slug);
  // While this runs the staging sweep leaves the folder alone; more than STAGING_SLOTS is `busy`.
  const leaveStage = enterStage(stage);
  try {
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    await rm(stage, { recursive: true, force: true });
    for (const file of options.files) {
      if (file.path === "matrix.json") continue;
      const destination = join(stage, file.path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, file.bytes, { flag: "wx", mode: 0o600 });
    }
    options.onProgress?.("staged");
    // A complete manifest the app runtime accepts: the Store version is authoritative, and an
    // artifact without its own runtime version gets today's default. Anything else fails here,
    // before anything is visible, instead of installing an app that cannot open.
    const manifest = {
      ...options.manifest, name: signed.name, slug, version: signed.version,
      runtime: options.manifest.runtime ?? "static", runtimeVersion: options.manifest.runtimeVersion ?? "^1.0.0",
      installed_from: { store: { listingId: signed.listingId, versionId: signed.versionId, version: signed.version } },
      // The tier is the Store's, never the artifact's own claim: community, with no first-party defaults.
      listingTrust: STORE_COMMUNITY_TRUST,
    };
    if (!AppManifestSchema.safeParse(manifest).success) throw new StoreError("incompatible");
    // Every refusal that needs no write is decided first, so the owner database is never touched
    // for an install that cannot happen: not under a slug another listing's data holds, not over an
    // app that is not being updated, and not for an update whose new access was not approved.
    // The same checks run again below, under the lock that publishes.
    await withOwnerFileMutation(homePath, async () => {
      await assertSlugNotHeldByAnotherListing(homePath, slug, signed.listingId);
      if (!options.replaceExisting && await pathExists(target)) throw new StoreError("conflict");
      options.decideGrant?.(await readCapabilityGrant(homePath, slug));
    });
    // Outside the owner-file lock (a database call). Tables left by an install that fails later are
    // empty or already this app's, and the next attempt reuses them.
    await provisionStoreAppTables(options.tables, { slug, name: signed.name, version: signed.version, manifest });
    options.onProgress?.("tables");
    await withOwnerFileMutation(homePath, async () => {
      const recordPath = installRecordPath(homePath, slug);
      const previousGrant = await readCapabilityGrant(homePath, slug);
      const previousRecord = await readRecordFile(recordPath);
      // Checked before anything changes: a refusal leaves no app, no grant and the record as it was.
      await assertSlugNotHeldByAnotherListing(homePath, slug, signed.listingId);
      const skip = new Set(options.skipped);
      const granted = options.decideGrant ? options.decideGrant(previousGrant) : signed.capabilities.filter(c => !skip.has(c.id));
      let restoreOld: (() => Promise<void>) | null = null;
      let published = false;
      try {
        // An update moves the previous version to Trash first (recoverable); a fresh install never overwrites.
        if (await pathExists(target)) {
          if (!options.replaceExisting) throw new StoreError("conflict");
          restoreOld = await options.replaceExisting(target);
        }
        await writeCapabilityGrants(homePath, slug, granted, []);
        options.onProgress?.("grants");
        // matrix.json is written last inside the staged folder; the record is committed before the
        // folder is published at once, so a visible app always has its record.
        const manifestText = JSON.stringify(manifest, null, 2) + "\n";
        await writeFile(join(stage, "matrix.json"), manifestText, { flag: "wx", mode: 0o600 });
        const hashes: Record<string, string> = { "matrix.json": createHash("sha256").update(manifestText).digest("hex") };
        for (const file of options.files) if (file.path !== "matrix.json") hashes[file.path] = createHash("sha256").update(file.bytes).digest("hex");
        await writeInstallRecord(homePath, slug, { listingId: signed.listingId, versionId: signed.versionId, version: signed.version, capabilities: granted, files: hashes });
        await mkdir(join(homePath, "apps"), { recursive: true });
        await rename(stage, target);
        published = true;
      } catch (error) {
        if (!published) {
          // Put everything back: the grant entry, the previous record, and the previous app.
          await restoreCapabilityGrant(homePath, slug, previousGrant).catch((restoreError: unknown) => console.warn("[store] grant rollback failed", restoreError instanceof Error ? restoreError.name : "UnknownError"));
          if (previousRecord === null) await rm(recordPath, { force: true });
          else await writeFile(recordPath, previousRecord, { mode: 0o600 });
          if (restoreOld) await restoreOld();
        }
        throw error;
      }
    });
    options.onProgress?.("published");
    return { path: `apps/${slug}`, slug };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  } finally {
    leaveStage();
  }
}
