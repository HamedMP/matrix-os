import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sql, type Kysely } from "kysely";
import { z } from "zod/v4";
import { StoreError, StoreSlugSchema, isFirstPartyListingId, isReservedStoreSlug, validateStoreStorage, type StoreSignedArtifact } from "@matrix-os/contracts/store";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { AppManifestSchema } from "../app-runtime/manifest-schema.js";
import { hasAppCommit, type AppRegistry } from "../app-db-registry.js";
import { createAppDb } from "../app-db.js";
import { listApps } from "../apps.js";
import { normalizeAppStorageSlug } from "../app-db-types.js";
import type { VerifiedFile } from "./artifact-verify.js";
import { assertCheckpointFoldersNotLinked, enterStage, isUndecidedCheckpoint, readInstallCheckpoint, readInstallCheckpoints, removeInstallCheckpoint, sweepInstallCheckpointTemporaries, writeInstallCheckpoint, type InstallCheckpoint } from "./staging.js";
import { fileDelete, trashList, trashRestore } from "../trash.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { resolveWithinHome } from "../path-security.js";
import { MAX_APP_MANIFEST_BYTES } from "../app-runtime/app-index.js";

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

/**
 * The owner database's app registry, as far as the Store uses it (null: no owner database).
 * `hasCommit` reads a registration's commit marker; a registry without it cannot be asked.
 */
export type StoreAppRegistry = Pick<AppRegistry, "register"> & Partial<Pick<AppRegistry, "hasCommit">>;

/**
 * The app is published and its checkpoint is kept, and the owner database did not say whether the
 * tables committed. Not a failed install: the outcome is whatever the checkpoint is decided to be
 * (reconcileInterruptedInstalls). To a caller that does not look, it is `unavailable`.
 */
export class StoreCommitPendingError extends StoreError {
  constructor(cause?: unknown) { super("unavailable", cause); }
}

/** How long a rejected registration waits for the database to say whether it committed. */
const COMMIT_LOOKUP_TIMEOUT_MS = 5_000;

/**
 * After a registration rejected once its publication had run: did it commit? The rejection does
 * not say (a connection lost after PostgreSQL committed rejects too), the commit marker does.
 * null when nobody can answer in time: the registry cannot be asked, or the database is away.
 */
async function readCommitOutcome(registry: StoreAppRegistry | null | undefined, slug: string, token: string, timeoutMs: number): Promise<boolean | null> {
  if (!registry?.hasCommit) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); timer.unref?.(); });
  const answer = registry.hasCommit(slug, token).then((committed): boolean | null => committed, (error: unknown) => {
    console.warn("[store] commit marker not read", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
    return null;
  });
  try { return await Promise.race([answer, late]); }
  finally { clearTimeout(timer); }
}

/** How long a publication holds the owner-file lock for its caller's last check (the org gate). */
const AUTHORIZE_TIMEOUT_MS = 5_000;

/**
 * The publication's last check, bounded: it runs with the owner-file lock held. Its refusal is
 * thrown as it is; one that does not answer in time is `unavailable` (nothing is published).
 */
export async function authorizePublication(authorize: (() => Promise<void>) | undefined, timeoutMs: number = AUTHORIZE_TIMEOUT_MS, signal?: AbortSignal): Promise<void> {
  if (!authorize) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(resolve => { timer = setTimeout(() => resolve("late"), timeoutMs); timer.unref?.(); });
  // Settled into a value, so a refusal that arrives after the time limit is not left unhandled.
  const asked = authorize().then((): { refusal: unknown } | null => null, (refusal: unknown) => ({ refusal }));
  let answer: Awaited<typeof asked> | "late";
  try { answer = await Promise.race([asked, late]); }
  finally { clearTimeout(timer); }
  if (answer === "late") throw new StoreError("unavailable");
  if (answer) throw answer.refusal;
  signal?.throwIfAborted();
}

export type StoreNamespaceLookup = (slug: string) => Promise<boolean>;

/** Check the database itself: schemas and KV allocations can outlive app registration. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a Transaction<any> is passed; the query is raw SQL.
export async function ownerDatabaseHasStoreNamespace(database: Kysely<any>, slug: string): Promise<boolean> {
  const result = await sql<{ occupied: boolean }>`
    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = ${slug})
        OR EXISTS (SELECT 1 FROM public._apps WHERE slug = ${slug})
        OR EXISTS (SELECT 1 FROM public._kv WHERE app = ${slug}) AS occupied
  `.execute(database);
  return result.rows[0]?.occupied !== false;
}

/** The gateway gives the Store a registry, and the registry has no schema catalog API. */
export function createStoreNamespaceLookup(databaseUrl: string): StoreNamespaceLookup {
  return async slug => {
    const { db, kysely } = createAppDb(databaseUrl, { connectionTimeoutMillis: 2000 });
    try {
      return await kysely.transaction().execute(async transaction => {
        await sql`SET LOCAL statement_timeout = '2s'`.execute(transaction);
        return ownerDatabaseHasStoreNamespace(transaction, slug);
      });
    } catch (error) { throw new StoreError("unavailable", error); }
    finally { await db.destroy(); }
  };
}

/**
 * Whether the registration that carried this commit marker for the app committed in the owner
 * database. It rejects (`unavailable`) when the database cannot answer.
 */
export type StoreCommitLookup = (slug: string, token: string) => Promise<boolean>;

export function createStoreCommitLookup(databaseUrl: string): StoreCommitLookup {
  return async (slug, token) => {
    const { db, kysely } = createAppDb(databaseUrl, { connectionTimeoutMillis: 2000 });
    try {
      return await kysely.transaction().execute(async transaction => {
        await sql`SET LOCAL statement_timeout = '2s'`.execute(transaction);
        return hasAppCommit(transaction, slug, token);
      });
    } catch (error) { throw new StoreError("unavailable", error); }
    finally { await db.destroy(); }
  };
}

/**
 * For a slug no install record or reservation of this listing holds yet. The owner database keeps
 * an app's schema, registry row and key-value data after its folder is gone (moved to Trash in
 * Files, say), so a namespace that exists there is some other app's data: `conflict`, before
 * anything is created next to it. A free one is reserved for this listing when its tables are
 * about to be created, so its own retry may reuse what a failed attempt left. Returns whether the
 * namespace is now this listing's. Callers hold withOwnerFileMutation(homePath).
 */
export async function claimFreeStoreNamespace(homePath: string, slug: string, listingId: string, options: { namespaceExists?: StoreNamespaceLookup; reserve: boolean; signal?: AbortSignal }): Promise<boolean> {
  if (await options.namespaceExists?.(normalizeAppStorageSlug(slug))) throw new StoreError("conflict");
  options.signal?.throwIfAborted();
  if (!options.reserve) return false;
  const reservation = namespaceReservationPath(homePath, slug);
  await mkdir(dirname(reservation), { recursive: true, mode: 0o700 });
  await writeAtomic(reservation, JSON.stringify(listingId));
  return true;
}

/**
 * Takes back the reservation an install attempt of this listing made (claimFreeStoreNamespace)
 * when that attempt was refused before anything of it was kept: the name is free again for any
 * listing. The reservation stays when it is not this listing's, when an install record holds the
 * name, and when the owner database holds data under it or cannot say (the listing's own retry
 * then still reuses what is there). Callers hold withOwnerFileMutation(homePath).
 */
async function releaseStoreNamespaceReservation(homePath: string, slug: string, listingId: string, namespaceExists?: StoreNamespaceLookup): Promise<void> {
  const path = namespaceReservationPath(homePath, slug);
  if (!await pathExists(path) || await pathExists(installRecordPath(homePath, slug))) return;
  if ((await readBoundedJsonFileWithIdentity(path, 1024))?.value !== listingId) return;
  if (await namespaceExists?.(normalizeAppStorageSlug(slug))) return;
  await rm(path, { force: true });
}

/** No other app on the computer (nested and legacy ones included) stores its data under `slug`. */
export async function assertNoAppStorageAlias(homePath: string, slug: string): Promise<void> {
  if (!await pathExists(resolveWithinHome(homePath, "apps")!)) return;
  const apps = await listApps(homePath, { includeInactiveDesigns: true });
  for (const app of apps) {
    // Match lazy bridge provisioning's storage identity, including nested and legacy apps.
    const identity = app.file.replace(/\/index\.html$/, "").replace(/\.html$/, "");
    if (app.file !== `${slug}/index.html` && normalizeAppStorageSlug(identity) === slug) throw new StoreError("conflict");
  }
}

/**
 * Creates (or migrates: new tables and columns are added, nothing is dropped) the tables an app's
 * manifest declares, in the owner database, before the app is published. It resolves only once
 * they exist, so progress is reported after the fact. An app that declares no tables needs none.
 * One that does is not installed on a computer without an owner database (`unavailable`): its
 * tables could never exist there. Callers first check that the slug is not another listing's.
 */
export async function provisionStoreAppTables(
  registry: StoreAppRegistry | null | undefined,
  app: { slug: string; name: string; version: string; manifest: Record<string, unknown> },
  /**
   * The publication that depends on the tables. It runs inside the registry's transaction, after
   * the tables exist and before they are committed: when it fails, the owner database is exactly
   * as it was. It is not run at all for an app without tables (false is returned). When this
   * rejects after the publication succeeded, the commit failed and the caller takes it back.
   */
  publish?: () => Promise<void>,
  /** Committed with the tables: after a stop, it tells whether this publication's transaction committed. */
  commitToken?: string,
): Promise<boolean> {
  const parsed = validateStoreStorage(app.manifest.storage);
  if (!parsed.success) throw new StoreError("incompatible", parsed.error);
  const tables = parsed.data?.tables ?? {};
  if (Object.keys(tables).length === 0) return false;
  if (!registry) throw new StoreError("unavailable");
  let ran = false;
  let publication: { error: unknown } | null = null;
  try {
    await registry.register({ slug: normalizeAppStorageSlug(app.slug), name: app.name, version: app.version, tables, ...(commitToken ? { commitToken } : {}) }, publish && (async () => {
      ran = true;
      try { await publish(); }
      catch (error) { publication = { error }; throw error; }
    }));
  } catch (error) {
    // The publication's own failure keeps its meaning (a conflict, an abort); the rest is the database's.
    const failed = publication as { error: unknown } | null;
    if (failed) throw failed.error;
    throw new StoreError("unavailable", error);
  }
  // A registry that returned without running the publication gave no transaction to publish in.
  if (publish && !ran) throw new StoreError("unavailable");
  return true;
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
  let raw: string;
  try { raw = await readFile(path, "utf8"); }
  catch (error) {
    // No policy file: there is no entry to remove, and nothing was written that needs undoing.
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && previous === null) return;
    throw error;
  }
  const policy = PolicySchema.parse(JSON.parse(raw));
  const apps = { ...policy.apps };
  if (previous) apps[slug] = previous; else delete apps[slug];
  await writeAtomic(path, serializePolicy({ ...policy, apps }));
}

/** One comparable form of a grant: the order of services and of actions is not a difference. */
function grantKey(grant: { services: Record<string, string[]> } | null): string {
  return JSON.stringify(grant && Object.entries(grant.services).map(([service, actions]) => [service, [...actions].sort()] as const).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Undoes a grant that was written under an earlier hold of the owner-file lock: puts `previous`
 * back only when the entry on disk is still exactly `written`. Anything else was set by the owner
 * after that write, is newer than `previous`, and stays; false is returned and nothing is written.
 * Callers hold withOwnerFileMutation(homePath): the comparison and the write are one critical section.
 */
export async function restoreCapabilityGrantIfUnchanged(homePath: string, slug: string, written: { services: Record<string, string[]> } | null, previous: { services: Record<string, string[]> } | null): Promise<boolean> {
  const current = grantKey(await readCapabilityGrant(homePath, slug));
  // Already what it was (the write never happened, or an earlier rollback got this far).
  if (current === grantKey(previous)) return true;
  if (current !== grantKey(written)) return false;
  await restoreCapabilityGrant(homePath, slug, previous);
  return true;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * The same rule for the install record: `previous` (the file's text; null: none) comes back only
 * while the record on disk is still the one whose text hashes to `writtenSha256`. A record that
 * is neither was rewritten since (an uninstall keeps the retired grant in it) and stays; false.
 * Callers hold withOwnerFileMutation(homePath).
 */
async function restoreInstallRecordIfUnchanged(homePath: string, slug: string, writtenSha256: string, previous: string | null): Promise<boolean> {
  const current = await readRecordFile(installRecordPath(homePath, slug));
  if (current === previous) return true;
  if (current === null || sha256(current) !== writtenSha256) return false;
  await writeRecordText(homePath, slug, previous);
  return true;
}

/** The policy holds at most this many apps; its reader rejects a larger file. */
const MAX_POLICY_APPS = 100;

/** Writes one app's entry, keeping every other. `busy` when the policy has no room for it. */
async function putCapabilityGrant(homePath: string, slug: string, grant: CapabilityGrant): Promise<void> {
  const path = join(homePath, "system/app-capabilities.json");
  let policy: z.infer<typeof PolicySchema> = { apps: {} };
  try {
    const raw = await readFile(path, "utf8");
    if (Buffer.byteLength(raw) > MAX_POLICY_BYTES) throw new StoreError("unavailable");
    policy = PolicySchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error instanceof StoreError ? error : new StoreError("unavailable", error);
  }
  const apps = { ...policy.apps, [slug]: grant };
  if (Object.keys(apps).length > MAX_POLICY_APPS) throw new StoreError("busy");
  const text = serializePolicy({ ...policy, apps });
  await mkdir(dirname(path), { recursive: true });
  await writeAtomic(path, text);
}

/**
 * Writes the app's grant and returns it. Callers hold withOwnerFileMutation(homePath): the read
 * and the replace are one critical section.
 *
 * A grant with no action is written as an explicit empty entry only for `empty: "explicit"`, the
 * Made by Matrix install: without an entry a first-party app would fall back to every connected
 * service. A community app has no such fallback, so with `empty: "none"` it takes no entry at all
 * (one an earlier install left is removed) and null is returned: an entry is capacity, and only
 * apps that were granted something use it.
 */
export async function writeCapabilityGrants(homePath: string, slug: string, capabilities: StoreSignedArtifact["capabilities"], skipped: readonly string[], empty: "explicit" | "none" = "explicit"): Promise<CapabilityGrant | null> {
  const grant = capabilityGrantFor(capabilities, skipped, empty);
  if (grant) await putCapabilityGrant(homePath, slug, grant);
  else await restoreCapabilityGrant(homePath, slug, null);
  return grant;
}

/** The entry writeCapabilityGrants writes for these capabilities (null: it leaves none). */
export function capabilityGrantFor(capabilities: StoreSignedArtifact["capabilities"], skipped: readonly string[], empty: "explicit" | "none" = "explicit"): CapabilityGrant | null {
  const skip = new Set(skipped);
  const services = Object.fromEntries(capabilities.filter(c => !skip.has(c.id) && c.actions.length > 0).map(c => [c.id, [...c.actions]]));
  return empty === "none" && Object.keys(services).length === 0 ? null : { services };
}

/** Per-file hashes of what the Store installed, kept outside the app folder (R-MY-5 edit detection). */
export function installRecordPath(homePath: string, slug: string): string {
  return join(homePath, "data/store-installs", `${slug}.json`);
}

/** An install record lists up to 2000 file hashes; anything larger is not one of ours. */
export const MAX_INSTALL_RECORD_BYTES = 2 * 1024 * 1024;
const RecordCapabilitiesSchema = z.array(z.object({ id: z.string(), name: z.string(), optional: z.boolean(), actions: z.array(z.string()) }));
const InstallRecordSchema = z.object({
  listingId: z.string(), versionId: z.string(), version: z.string(),
  /** What was granted at install (skipped services excluded). The live grant is the capability policy. */
  capabilities: RecordCapabilitiesSchema,
  /** Everything the installed version declared, granted or not (what My apps shows). Absent in older records. */
  declared: RecordCapabilitiesSchema.optional(),
  /** Per-file hashes, matrix.json included; empty for a Made by Matrix app (the gallery owns its files). */
  files: z.record(z.string(), z.string()),
});
export type InstallRecord = z.infer<typeof InstallRecordSchema>;

/**
 * What an uninstall took out of the capability policy, kept in the install record for its Undo:
 * the grant entry as it was (null: the app had none), the Trash entry the app went to, and whether
 * the uninstall itself wrote this record (an app from before the Store kept records).
 */
const RetiredGrantSchema = z.strictObject({
  entryId: z.uuid(),
  grant: z.object({ services: z.record(z.string(), z.array(z.string())) }).nullable(),
  createdRecord: z.boolean(),
});

async function readRecordObject(homePath: string, slug: string): Promise<Record<string, unknown> | null> {
  const file = await readBoundedJsonFileWithIdentity(installRecordPath(homePath, slug), MAX_INSTALL_RECORD_BYTES);
  const value: unknown = file?.value;
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * Uninstall: the app is in Trash, so its grant entry no longer belongs in the policy, where it
 * would count against the 100 apps the policy holds for as long as the owner keeps the computer.
 * The entry moves into the install record, bound to the Trash entry: the record still holds the
 * slug and its kept data for this listing, and the Store's Undo puts exactly this grant back.
 * False when there is no readable record to keep it in; the entry then stays where it is.
 * Callers hold withOwnerFileMutation(homePath).
 */
export async function retireCapabilityGrant(homePath: string, slug: string, undo: { entryId: string; createdRecord: boolean }): Promise<boolean> {
  const record = await readRecordObject(homePath, slug);
  if (!record) return false;
  const live = await readCapabilityGrant(homePath, slug);
  // A replay of the same uninstall (replayInterruptedUninstalls) may find the entry already out
  // of the policy: what was kept for this Trash entry the first time is still the grant.
  const earlier = RetiredGrantSchema.safeParse(record.retired).data;
  const grant = live ?? (earlier?.entryId === undo.entryId ? earlier.grant : null);
  const retired = RetiredGrantSchema.parse({ entryId: undo.entryId, grant, createdRecord: undo.createdRecord });
  // The record first: a stop between the two writes leaves the entry in the policy, never lost.
  await writeAtomic(installRecordPath(homePath, slug), JSON.stringify({ ...record, retired }));
  if (live) await restoreCapabilityGrant(homePath, slug, null);
  return true;
}

/**
 * Undo, before the app is put back: the grant that uninstall retired returns to the policy, so
 * the app is never visible without it (`busy` when the policy has no room: the app stays in
 * Trash). Only for the Trash entry it was retired with; null for any other, and nothing changes.
 * `settle` is for after the app is back, `revert` for when it could not be put back.
 * Callers hold withOwnerFileMutation(homePath).
 */
export async function reviveCapabilityGrant(homePath: string, slug: string, entryId: string): Promise<{ settle(): Promise<void>; revert(): Promise<void> } | null> {
  const record = await readRecordObject(homePath, slug);
  const retired = RetiredGrantSchema.safeParse(record?.retired).data;
  if (!record || !retired || retired.entryId !== entryId) return null;
  // An entry that is there now was set since the uninstall and is newer: it stays.
  const revived = retired.grant !== null && await readCapabilityGrant(homePath, slug) === null;
  if (revived) await putCapabilityGrant(homePath, slug, retired.grant!);
  return {
    async settle() {
      if (retired.createdRecord) { await rm(installRecordPath(homePath, slug), { force: true }); return; }
      const { retired: _retired, ...rest } = record;
      await writeAtomic(installRecordPath(homePath, slug), JSON.stringify(rest));
    },
    async revert() { if (revived) await restoreCapabilityGrant(homePath, slug, null); },
  };
}

/** The app's install record, or null when there is none or it cannot be read as one. */
export async function readInstallRecord(homePath: string, slug: string): Promise<InstallRecord | null> {
  const file = await readBoundedJsonFileWithIdentity(installRecordPath(homePath, slug), MAX_INSTALL_RECORD_BYTES);
  return InstallRecordSchema.safeParse(file?.value).data ?? null;
}

export async function readRecordFile(path: string): Promise<string | null> {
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
export async function assertSlugNotHeldByAnotherListing(homePath: string, slug: string, listingId: string): Promise<boolean> {
  if (await pathExists(installRecordPath(homePath, slug))) {
    const record = await readInstallRecord(homePath, slug);
    if (record?.listingId !== listingId) throw new StoreError("conflict");
    return true;
  }
  const path = namespaceReservationPath(homePath, slug);
  if (!await pathExists(path)) return false;
  const reservation = await readBoundedJsonFileWithIdentity(path, 1024);
  if (reservation?.value !== listingId) throw new StoreError("conflict");
  return true;
}

function namespaceReservationPath(homePath: string, slug: string): string {
  return join(homePath, "data/store-reservations", `${StoreSlugSchema.parse(slug)}.json`);
}

async function writeInstallRecord(homePath: string, slug: string, record: InstallRecord): Promise<void> {
  const path = installRecordPath(homePath, slug);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeAtomic(path, JSON.stringify(record));
}

/**
 * A Made by Matrix install keeps an install record too. Its data (database namespace, grant) is
 * keyed by its slug and kept after an uninstall exactly like a community app's, so the slug must
 * stay held: with the record, assertSlugNotHeldByAnotherListing refuses a community listing that
 * uses the same slug. `files` is empty (the gallery owns the app's files; the Store offers no
 * update for it). Returns how to put the previous record back. Callers hold
 * withOwnerFileMutation(homePath).
 */
export async function writeFirstPartyInstallRecord(homePath: string, slug: string, listing: { id: string; version: string; worksWith: InstallRecord["capabilities"] }, granted: InstallRecord["capabilities"]): Promise<() => Promise<void>> {
  const previous = await readRecordFile(installRecordPath(homePath, slug));
  await writeInstallRecord(homePath, slug, firstPartyInstallRecord(listing, granted));
  return () => writeRecordText(homePath, slug, previous);
}

function firstPartyInstallRecord(listing: { id: string; version: string; worksWith: InstallRecord["capabilities"] }, granted: InstallRecord["capabilities"]): InstallRecord {
  return { listingId: listing.id, versionId: `${listing.id}@${listing.version}`, version: listing.version, capabilities: granted, declared: listing.worksWith, files: {} };
}

/**
 * What a Made by Matrix install writes besides the app, for its checkpoint
 * (InstallCheckpoint.written): the grant entry writeCapabilityGrants leaves and the hash of the
 * record writeFirstPartyInstallRecord writes, for the same listing and skipped services.
 */
export function firstPartyInstallWrites(listing: { id: string; version: string; worksWith: InstallRecord["capabilities"] }, skipped: readonly string[]): NonNullable<InstallCheckpoint["written"]> {
  const skip = new Set(skipped);
  const record = firstPartyInstallRecord(listing, listing.worksWith.filter(service => !skip.has(service.id)));
  return { grant: capabilityGrantFor(listing.worksWith, skipped), recordSha256: sha256(JSON.stringify(record)) };
}

/** Whether any install record holds this slug (readable or not). */
export async function hasInstallRecord(homePath: string, slug: string): Promise<boolean> {
  return (await readRecordFile(installRecordPath(homePath, slug))) !== null;
}

/** Each step is reported after it happened: "tables" means the app's tables exist (or it has none). */
export type InstallProgress = (step: "verified" | "staged" | "tables" | "grants" | "published") => void | Promise<void>;

/**
 * Community install (R-IN-9b steps 3-8): stage privately in data/store-staging/install-<id>,
 * stamp installed_from, write grants, then publish by renaming the staged folder into apps/<slug>
 * last. A failure before publish leaves only private staging (removed here, or by the sweeper).
 */
/**
 * An update's replacement step: moves the old app aside and returns where it went and how to put
 * it back (`restore` resolves false when it could not).
 */
export type ReplaceExisting = (target: string) => Promise<{ trash: { trashPath: string; entryId: string }; restore(): Promise<boolean> }>;

/** The replacement every update uses: the previous version goes to Trash, where it stays recoverable. */
export function replaceWithTrash(homePath: string, slug: string): ReplaceExisting {
  return async () => {
    const moved = await fileDelete(homePath, `apps/${slug}`, { withUndo: true });
    if (!moved.ok || !moved.trashPath || !moved.entryId) throw new StoreError("conflict");
    const trash = { trashPath: moved.trashPath, entryId: moved.entryId };
    return { trash, restore: async () => (await trashRestore(homePath, trash.trashPath, trash.entryId)).ok };
  };
}

export type CapabilityGrant = { services: Record<string, string[]> };

/**
 * Decides what the app is granted from its live grant (null: no entry), read under the owner-file
 * lock. It runs before anything is changed, so a refusal (a StoreError) leaves the app, its grant
 * and its record as they were. Without one, the grant is the declared access minus `skipped`.
 */
export type DecideGrant = (live: CapabilityGrant | null) => StoreSignedArtifact["capabilities"];

export async function installCommunityApp(options: { homePath: string; signed: StoreSignedArtifact; files: VerifiedFile[]; manifest: Record<string, unknown>; skipped: readonly string[]; jobId: string; onProgress?: InstallProgress; replaceExisting?: ReplaceExisting; checkReplacement?: () => Promise<void>; signal?: AbortSignal; namespaceExists?: StoreNamespaceLookup; decideGrant?: DecideGrant; tables?: StoreAppRegistry | null; commitLookupTimeoutMs?: number; authorize?: () => Promise<void>; authorizeTimeoutMs?: number }): Promise<{ path: string; slug: string }> {
  const { homePath, signed, signal } = options;
  signal?.throwIfAborted();
  const slug = StoreSlugSchema.parse(signed.slug);
  // PostgreSQL reserves pg_* names and ships these shared schemas. The app bridge uses the
  // same storage identity even when a manifest omits tables.
  // PostgreSQL schema names, and a bundled starter's or system app's name, are never a community
  // app's, free here or not: the app bridges and the starter's kept data are bound to that name.
  // The platform refuses the same slugs at submission (one rule, isReservedStoreSlug).
  if (isReservedStoreSlug(slug)) throw new StoreError("conflict");
  const namespace = normalizeAppStorageSlug(slug);
  const stagingRoot = join(homePath, "data/store-staging/installs");
  const stage = join(stagingRoot, options.jobId);
  const target = resolveWithinHome(homePath, `apps/${slug}`)!;
  // While this runs the staging sweep leaves the folder alone; more than STAGING_SLOTS is `busy`.
  const leaveStage = enterStage(stage);
  // Whether this attempt wrote the name's reservation, and whether the caller's answer refused it.
  let reservedHere = false;
  let refused = false;
  try {
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    await rm(stage, { recursive: true, force: true });
    for (const file of options.files) {
      signal?.throwIfAborted();
      if (file.path === "matrix.json") continue;
      const destination = join(stage, file.path);
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      await writeFile(destination, file.bytes, { flag: "wx", mode: 0o600 });
    }
    await options.onProgress?.("staged");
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
    const storage = validateStoreStorage(options.manifest.storage);
    if (!storage.success) throw new StoreError("incompatible", storage.error);
    const hasTables = Object.keys(storage.data?.tables ?? {}).length > 0;
    // Every refusal that needs no write is decided first, so the owner database is never touched
    // for an install that cannot happen: not under a slug another listing's data holds, not over an
    // app that is not being updated, and not for an update whose new access was not approved.
    // The same checks run again below, under the lock that publishes.
    //
    // A name nobody holds is reserved here, before the caller's first answer under the lock. So
    // a refusal there (installs paused, the org's approval) takes this attempt's reservation back
    // (releaseStoreNamespaceReservation, below): an app that never installed holds no name.
    const owned = await withOwnerFileMutation(homePath, async () => {
      const owned = await assertSlugNotHeldByAnotherListing(homePath, slug, signed.listingId);
      if (Boolean(options.replaceExisting) !== await pathExists(target)) throw new StoreError("conflict");
      await assertNoAppStorageAlias(homePath, namespace);
      await options.checkReplacement?.();
      options.decideGrant?.(await readCapabilityGrant(homePath, slug));
      if (owned) return true;
      reservedHere = await claimFreeStoreNamespace(homePath, slug, signed.listingId, { namespaceExists: options.namespaceExists, reserve: Boolean(options.tables) && hasTables, signal });
      return reservedHere;
    });
    signal?.throwIfAborted();
    // Set once the app is published: how to take that back if the tables then fail to commit.
    let takeBack: (() => Promise<void>) | null = null;
    // An app with tables is published inside the transaction that creates them. Its checkpoint
    // carries that transaction's commit marker and stays until the commit: a gateway that stops
    // in between asks the database, at its next start, whether to keep the new app or put the
    // old one back (reconcileInterruptedInstalls).
    const commitToken = hasTables ? randomUUID() : null;
    const commit = { awaited: false };
    const publishLocked = () => withOwnerFileMutation(homePath, async () => {
      signal?.throwIfAborted();
      // The caller's word (the install switch, the org's approval: either can change while the app
      // is downloaded, staged and migrated, and while this publication waited for the lock). It is
      // asked with the lock held, so no other writer can stretch the time between the answer and
      // the publication, and each call is bounded. A refusal or no answer publishes nothing, and
      // the transaction that created the tables rolls back. Asked twice:
      // - before anything changes, after every check that only reads (an update scans and hashes
      //   the installed app first), so a refusal usually leaves nothing to put back;
      // - again as the last thing before the rename that makes the release visible: an update has
      //   moved the installed app to Trash by then, and a pause meanwhile takes all of it back.
      const authorizeNow = async () => {
        try { await authorizePublication(options.authorize, options.authorizeTimeoutMs ?? AUTHORIZE_TIMEOUT_MS, signal); }
        catch (error) { refused = true; throw error; }
      };
      // An earlier publication of this app that is still waiting for that answer is decided
      // first, at the next start: publishing over it would overwrite what the decision needs. The
      // same for a checkpoint this build cannot read.
      if (isUndecidedCheckpoint(await readInstallCheckpoint(homePath, slug))) throw new StoreError("unavailable");
      const recordPath = installRecordPath(homePath, slug);
      const previousGrant = await readCapabilityGrant(homePath, slug);
      const previousRecord = await readRecordFile(recordPath);
      // Checked before anything changes: a refusal leaves no app, no grant and the record as it was.
      const stillOwned = await assertSlugNotHeldByAnotherListing(homePath, slug, signed.listingId);
      if (owned && !stillOwned) throw new StoreError("conflict");
      await assertNoAppStorageAlias(homePath, namespace);
      const skip = new Set(options.skipped);
      const granted = options.decideGrant ? options.decideGrant(previousGrant) : signed.capabilities.filter(c => !skip.has(c.id));
      // An update moves the previous version to Trash first (recoverable); a fresh install never overwrites.
      const replaceExisting = options.replaceExisting;
      if (Boolean(replaceExisting) !== await pathExists(target)) throw new StoreError("conflict");
      await options.checkReplacement?.();
      // matrix.json is written last inside the staged folder; its hash is in the record.
      const manifestText = JSON.stringify(manifest) + "\n";
      const hashes: Record<string, string> = { "matrix.json": sha256(manifestText) };
      for (const file of options.files) if (file.path !== "matrix.json") hashes[file.path] = createHash("sha256").update(file.bytes).digest("hex");
      const record: InstallRecord = { listingId: signed.listingId, versionId: signed.versionId, version: signed.version, capabilities: granted, declared: signed.capabilities, files: hashes };
      const recordText = JSON.stringify(record);
      await authorizeNow();
      // From here the app, its grant and its record change. What they were is on disk first: a
      // gateway that stops before the publish puts them back at its next start. What they become
      // is there too, so a rollback that runs later (after the owner had the app for a while)
      // can tell this install's grant and record from ones changed since.
      let checkpoint: InstallCheckpoint = {
        slug, listingId: signed.listingId, startedAt: new Date().toISOString(), replacing: Boolean(replaceExisting), previousGrant, previousRecord, trash: null,
        commit: commitToken ? { token: commitToken, versionId: signed.versionId } : null,
        // A community app that is granted nothing takes no entry (and has no access without one).
        written: { grant: capabilityGrantFor(granted, [], "none"), recordSha256: sha256(recordText) },
      };
      signal?.throwIfAborted();
      await writeInstallCheckpoint(homePath, checkpoint);
      let restoreOld: (() => Promise<boolean>) | null = null;
      // Published (and committed, when it has tables), or everything is back as it was: only then
      // is the checkpoint removed.
      let settled = false;
      try {
        if (replaceExisting) {
          const replaced = await replaceExisting(target);
          restoreOld = replaced.restore;
          checkpoint = { ...checkpoint, trash: replaced.trash };
          await writeInstallCheckpoint(homePath, checkpoint);
        }
        const written = await writeCapabilityGrants(homePath, slug, granted, [], "none");
        await options.onProgress?.("grants");
        // The record is committed before the folder is published at once, so a visible app
        // always has its record.
        await writeFile(join(stage, "matrix.json"), manifestText, { flag: "wx", mode: 0o600 });
        await writeRecordText(homePath, slug, recordText);
        await mkdir(join(homePath, "apps"), { recursive: true });
        // The last check: nothing but the rename follows it. A refusal (`paused` as it is) puts
        // the grant, the record and an update's previous app back, below.
        await authorizeNow();
        signal?.throwIfAborted();
        await rename(stage, target);
        settled = true;
        commit.awaited = commitToken !== null;
        const restorePrevious = restoreOld;
        const published = checkpoint;
        // Runs under a later hold of the lock. What the owner changed in between is theirs: the
        // new version is moved back to private staging only while it is still the folder published
        // here, and the grant is put back only while it is still the one written here.
        takeBack = async () => {
          const manifestNow = await readBoundedJsonFileWithIdentity(join(target, "matrix.json"), MAX_APP_MANIFEST_BYTES);
          const versionNow = z.object({ installed_from: z.object({ store: VersionRefSchema }) }).safeParse(manifestNow?.value).data?.installed_from.store.versionId;
          if (versionNow !== signed.versionId) throw new StoreError("conflict");
          // With where the previous app went: a stop in the middle of this is finished at the next start.
          await writeInstallCheckpoint(homePath, published);
          await rename(target, stage);
          if (!await restoreCapabilityGrantIfUnchanged(homePath, slug, written, previousGrant)) console.warn("[store] grant changed during the install; the owner's grant is kept");
          if (!await restoreInstallRecordIfUnchanged(homePath, slug, published.written!.recordSha256, previousRecord)) console.warn("[store] install record changed during the install; it is kept");
          if (restorePrevious && !await restorePrevious()) throw new StoreError("unavailable");
          await removeInstallCheckpoint(homePath, slug);
          commit.awaited = false;
        };
      } catch (error) {
        // Nothing was published. Put everything back: the grant entry, the previous record, and
        // the previous app.
        const grantBack = await restoreCapabilityGrant(homePath, slug, previousGrant).then(() => true, (restoreError: unknown) => {
          console.warn("[store] grant rollback failed", restoreError instanceof Error ? restoreError.name : "UnknownError");
          return false;
        });
        if (previousRecord === null) await rm(recordPath, { force: true });
        else await writeFile(recordPath, previousRecord, { mode: 0o600 });
        const appBack = restoreOld ? await restoreOld() : true;
        if (!appBack) console.warn("[store] previous app could not be restored from Trash");
        // A rollback that could not finish keeps its checkpoint: the next start finishes it.
        settled = grantBack && appBack;
        throw error;
      } finally {
        if (settled && !commit.awaited) await removeInstallCheckpoint(homePath, slug).catch((cleanupError: unknown) => console.warn("[store] install checkpoint not removed", cleanupError instanceof Error ? cleanupError.name : "UnknownError"));
      }
    });
    const publish = publishLocked;
    // The tables are created or migrated, the app is published, and only then are the tables
    // committed: one transaction (provisionStoreAppTables). A migration or a publication that fails
    // leaves the owner database as it was, so the installed version keeps the schema it runs on.
    // The publication takes the owner-file lock itself; the migration runs outside it.
    try {
      const provisioned = await provisionStoreAppTables(options.tables, { slug, name: signed.name, version: signed.version, manifest }, async () => {
        await options.onProgress?.("tables");
        await publish();
      }, commitToken ?? undefined);
      if (!provisioned) {
        if (!owned && await options.namespaceExists?.(namespace)) throw new StoreError("conflict");
        await options.onProgress?.("tables");
        await publish();
      }
    } catch (error) {
      const undo = takeBack as (() => Promise<void>) | null;
      // Published inside the tables' transaction, and then the registration rejected. That is not
      // yet a rollback: PostgreSQL may have committed before the connection dropped. The commit
      // marker decides, as it does at a start (reconcileInterruptedInstalls).
      const committed = undo && commitToken ? await readCommitOutcome(options.tables, namespace, commitToken, options.commitLookupTimeoutMs ?? COMMIT_LOOKUP_TIMEOUT_MS) : false;
      if (committed === null) {
        // No answer. Taking the app back could leave the old app on the new schema, so nothing
        // moves: the checkpoint stays, the install is reported as not done, another publication of
        // this app is refused, and the next start asks the database again.
        console.warn("[store] commit result unknown; the install waits for recovery");
        throw new StoreCommitPendingError(error);
      }
      if (!committed) {
        // The tables did not commit: the previous state comes back. If that cannot finish, its
        // checkpoint stays and the next start finishes it.
        if (undo) await withOwnerFileMutation(homePath, undo).catch((undoError: unknown) => console.warn("[store] publication could not be taken back", undoError instanceof Error ? undoError.name : "UnknownError"));
        throw error;
      }
      // Committed: the new app and its tables are in place, only the acknowledgement was lost.
    }
    // The tables are committed with the app in place: the checkpoint has nothing left to decide.
    // One that cannot be removed is cleared at the next start, which finds the commit marker.
    if (commit.awaited) await withOwnerFileMutation(homePath, () => removeInstallCheckpoint(homePath, slug)).catch((cleanupError: unknown) => console.warn("[store] install checkpoint not removed", cleanupError instanceof Error ? cleanupError.name : "UnknownError"));
    await options.onProgress?.("published");
    return { path: `apps/${slug}`, slug };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    // Refused by the caller's answer, so nothing was published and the tables' transaction rolled
    // back: the name this attempt reserved is given back. A reservation that cannot be given
    // back stays (it only ever keeps the name for this listing).
    if (reservedHere && refused) {
      await withOwnerFileMutation(homePath, () => releaseStoreNamespaceReservation(homePath, slug, signed.listingId, options.namespaceExists))
        .catch((releaseError: unknown) => console.warn("[store] name reservation not released", releaseError instanceof StoreError ? releaseError.code : releaseError instanceof Error ? releaseError.name : "UnknownError"));
    }
    throw error;
  } finally {
    leaveStage();
  }
}

const VersionRefSchema = z.object({ versionId: z.string().min(1).max(120) });

function recordedVersion(recordText: string | null): string | null {
  if (recordText === null) return null;
  try { return VersionRefSchema.safeParse(JSON.parse(recordText)).data?.versionId ?? null; }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

async function writeRecordText(homePath: string, slug: string, text: string | null): Promise<void> {
  const path = installRecordPath(homePath, slug);
  if (text === null) { await rm(path, { force: true }); return; }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeAtomic(path, text);
}

/** The app an interrupted update or uninstall moved to Trash at or after `since`: the newest such entry. */
export async function findTrashedApp(homePath: string, slug: string, since: string): Promise<{ trashPath: string; entryId?: string } | null> {
  const moved = (await trashList(homePath)).entries
    .filter(entry => entry.type === "directory" && entry.originalPath.replace(/^\/+/, "").replace(/\/+$/, "") === `apps/${slug}` && entry.deletedAt >= since)
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))[0];
  return moved ? { trashPath: moved.trashPath, ...(moved.entryId ? { entryId: moved.entryId } : {}) } : null;
}

/**
 * What the install of a checkpoint without `written` (an earlier build's) wrote, read back from
 * the computer: its install record is the one on disk while that is a plain record of the
 * checkpoint's listing (and release, when the checkpoint names one) that is not the previous
 * record and holds no retired grant (an uninstall's rewrite); the grant it wrote is the one that
 * record says was granted. null: the record on disk is not that install's any more, so nothing
 * tells its grant from one set since.
 *
 * The form of a grant that names no action comes from what kind of install it was, never from
 * what the policy holds now (the owner may have changed that since): a Made by Matrix install
 * always wrote an explicit empty entry. A community install that granted nothing left no entry
 * or an empty one, depending on the build, so neither is known to be its write: `grant` is
 * "unknown" and the owner's entry, whatever it is, is kept.
 */
async function writtenByEarlierCheckpoint(homePath: string, slug: string, checkpoint: InstallCheckpoint): Promise<{ grant: CapabilityGrant | null | "unknown"; recordSha256: string } | null> {
  const text = await readRecordFile(installRecordPath(homePath, slug));
  if (text === null || text === checkpoint.previousRecord) return null;
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
  const record = InstallRecordSchema.safeParse(value).data;
  if (!record || record.listingId !== checkpoint.listingId || (value as Record<string, unknown>).retired !== undefined) return null;
  if (checkpoint.commit && record.versionId !== checkpoint.commit.versionId) return null;
  const recordSha256 = sha256(text);
  if (isFirstPartyListingId(checkpoint.listingId)) return { grant: capabilityGrantFor(record.capabilities, [], "explicit"), recordSha256 };
  return { grant: capabilityGrantFor(record.capabilities, [], "none") ?? "unknown", recordSha256 };
}

/**
 * A rollback's last step: the grant entry and the install record from before the install come
 * back, but only over what that install wrote. The owner may have had the app for a while (a
 * publication that waited for its commit result, a rollback that stopped half way): a grant
 * changed or revoked since, or a record rewritten since, is newer than the checkpoint and stays.
 * Callers hold withOwnerFileMutation(homePath).
 */
async function undoCheckpointWrites(homePath: string, slug: string, checkpoint: InstallCheckpoint): Promise<void> {
  const written = checkpoint.written ?? await writtenByEarlierCheckpoint(homePath, slug, checkpoint);
  if (!written) {
    // Nothing on the computer is known to be this install's. What already is as it was needs no
    // write; anything else is kept.
    if (grantKey(await readCapabilityGrant(homePath, slug)) !== grantKey(checkpoint.previousGrant)) console.warn("[store] grant not known to be the install's; it is kept");
    if (await readRecordFile(installRecordPath(homePath, slug)) !== checkpoint.previousRecord) console.warn("[store] install record not known to be the install's; it is kept");
    return;
  }
  if (written.grant === "unknown") {
    if (grantKey(await readCapabilityGrant(homePath, slug)) !== grantKey(checkpoint.previousGrant)) console.warn("[store] grant not known to be the install's; it is kept");
  } else if (!await restoreCapabilityGrantIfUnchanged(homePath, slug, written.grant, checkpoint.previousGrant)) {
    console.warn("[store] grant changed since the install; the owner's grant is kept");
  }
  if (!await restoreInstallRecordIfUnchanged(homePath, slug, written.recordSha256, checkpoint.previousRecord)) console.warn("[store] install record changed since the install; it is kept");
}

/**
 * Start-up recovery for installs and updates a stopped gateway left half done (install jobs are in
 * memory and are lost with the process). For every checkpoint, under the owner-file lock:
 * - The app folder is missing (the gateway stopped between moving the old version to Trash, or
 *   writing the grant and record, and the publish): an update's previous app is restored from
 *   Trash, and the grant entry and install record are put back as they were. Nothing of the new
 *   version was visible, so nothing is lost; the owner starts the install or update again.
 * - The app folder is there: the publish happened, or nothing had moved. Only when the previous
 *   version is in place with a record for another version, or with no grant entry at all (a
 *   rollback that put the app back but could not finish), are those two put back. A grant entry
 *   that exists is never overwritten here.
 * - The app folder is the new version and the checkpoint has a commit marker: the app was
 *   published inside the transaction that creates its tables, and the stop was around its commit.
 *   The owner database says which side. Committed: the new app stays. Not committed (the database
 *   rolled the tables back): the new app goes to Trash and everything is put back as in the first
 *   case, so the app and its schema are the same version again. No answer: `pending`.
 * A checkpoint is removed once its app is consistent. When the Trash entry is gone the old app
 * cannot come back; its record and grant still do (the app counts as uninstalled, data kept). A
 * step that fails for another reason leaves the checkpoint for the next start (`pending`).
 */
export async function reconcileInterruptedInstalls(
  homePath: string,
  /**
   * `committed` asks the owner database for a commit marker. Left out, it is the database of
   * DATABASE_URL (the one the gateway's app registry writes to); null means there is none.
   */
  options: {
    committed?: StoreCommitLookup | null;
    /**
     * A running gateway decides one app's checkpoint that waits for its commit result, and no
     * other: every other checkpoint may belong to an install that is running right now. The
     * caller makes sure nothing else is changing this app.
     */
    onlyAwaitingCommit?: string;
  } = {},
): Promise<{ restored: string[]; cleared: string[]; pending: string[] }> {
  const result = { restored: [] as string[], cleared: [] as string[], pending: [] as string[] };
  const lookup = options.committed !== undefined ? options.committed
    : process.env.DATABASE_URL ? createStoreCommitLookup(process.env.DATABASE_URL) : null;
  let saved: Awaited<ReturnType<typeof readInstallCheckpoints>>;
  if (options.onlyAwaitingCommit !== undefined) {
    // A running gateway reads that one app's checkpoint and touches no other file: another app's
    // install may be between writing its checkpoint's temporary file and renaming it. That read
    // follows the path, so a home whose checkpoint folder is a link is refused before it.
    await assertCheckpointFoldersNotLinked(homePath);
    const one = await readInstallCheckpoint(homePath, options.onlyAwaitingCommit);
    saved = one?.checkpoint?.commit ? [{ slug: options.onlyAwaitingCommit, checkpoint: one.checkpoint }] : [];
  } else {
    // A start: no install is running yet, so a temporary file here is a crash's leftover.
    await withOwnerFileMutation(homePath, () => sweepInstallCheckpointTemporaries(homePath));
    // The pass that moves on through a folder with more checkpoints than one pass looks at.
    saved = await readInstallCheckpoints(homePath, { advance: true });
  }
  for (const { slug, checkpoint, unknownFormat } of saved) {
    try {
      // A journal in a format this build cannot read (a later build's, after a rollback) may be
      // the only record that ties published files to a commit nobody has confirmed. It is never
      // removed here: the app stays undecided until a build that reads the journal decides it.
      if (unknownFormat) {
        console.warn("[store] install checkpoint in an unknown format is kept");
        result.pending.push(slug);
        continue;
      }
      // Asked before the owner-file lock is taken (a database round trip). null: no answer.
      let committed: boolean | null = null;
      if (checkpoint?.commit && lookup) {
        committed = await lookup(normalizeAppStorageSlug(slug), checkpoint.commit.token).catch((error: unknown) => {
          console.warn("[store] commit marker not read", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
          return null;
        });
      }
      // A running gateway only acts on the database's answer; without one the checkpoint waits.
      if (options.onlyAwaitingCommit !== undefined && committed === null) { result.pending.push(slug); continue; }
      const outcome = await withOwnerFileMutation(homePath, async (): Promise<"restored" | "cleared" | "pending"> => {
        // Again with the lock held, before the first change: nothing is moved, restored or
        // rewritten on a home where the checkpoint could not be removed afterwards.
        await assertCheckpointFoldersNotLinked(homePath);
        // Not a checkpoint this Store wrote: nothing can be put back from it.
        if (!checkpoint) { await removeInstallCheckpoint(homePath, slug); return "cleared"; }
        let restored = false;
        let putBack = true;
        // Where an update's previous app went. Looked up before anything else goes to Trash.
        const previousApp = async () => checkpoint.replacing ? checkpoint.trash ?? await findTrashedApp(homePath, slug, checkpoint.startedAt) : null;
        let trash: Awaited<ReturnType<typeof previousApp>> | undefined;
        if (await pathExists(join(homePath, "apps", slug))) {
          putBack = false;
          const manifest = await readBoundedJsonFileWithIdentity(join(homePath, "apps", slug, "matrix.json"), MAX_APP_MANIFEST_BYTES);
          const installed = z.object({ installed_from: z.object({ store: VersionRefSchema }) }).safeParse(manifest?.value).data?.installed_from.store.versionId ?? null;
          const previous = recordedVersion(checkpoint.previousRecord);
          if (checkpoint.commit && installed === checkpoint.commit.versionId) {
            // The new version is visible, and the stop was somewhere around the commit of its
            // tables. Without the database's answer nothing is decided (the next start asks again).
            if (committed === null) return "pending";
            if (!committed) {
              // Its tables were never committed: it leaves (to Trash), and the state from before
              // the install or update comes back below.
              trash = await previousApp();
              if (!(await fileDelete(homePath, `apps/${slug}`)).ok) return "pending";
              putBack = true;
            }
          } else if (installed !== null && installed === previous) {
            // A rollback put the previous app back and stopped before it was done with the grant
            // and the record. The owner has had the app since, so the same rule finishes it.
            await undoCheckpointWrites(homePath, slug, checkpoint);
          }
        }
        if (putBack) {
          if (checkpoint.replacing) {
            if (trash === undefined) trash = await previousApp();
            if (trash) {
              const back = await trashRestore(homePath, trash.trashPath, trash.entryId);
              // 404: the Trash was emptied. Anything else may work at the next start.
              if (!back.ok && back.status !== 404) return "pending";
              restored = back.ok;
            }
          }
          await undoCheckpointWrites(homePath, slug, checkpoint);
        }
        await removeInstallCheckpoint(homePath, slug);
        return restored ? "restored" : "cleared";
      });
      result[outcome].push(slug);
    } catch (error) {
      console.warn("[store] interrupted install not reconciled", error instanceof Error ? error.name : "UnknownError");
      result.pending.push(slug);
    }
  }
  return result;
}
