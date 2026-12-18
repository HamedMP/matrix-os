import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod/v4";
import { AppIdentitySchema } from "@matrix-os/contracts";
import {
  APP_OS_SCOPE_NAMES, AppOsScopeSchema, MAX_APP_GRANTS_APPS, MAX_APP_GRANTS_FILE_BYTES, type AppOsFailure, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { atomicWriteJson } from "../state-ops.js";
import { auditApprovals, type AppOsAuditEvent } from "./audit.js";
import { APP_OS_GRANTS_FILE, GrantsUnavailableError, readAuthorityFile } from "./authority.js";
import { createInstallationIds } from "./installation-ids.js";
import { bindingCreatedWith, bindingsRemovedWith, createInstallationLocator, isInstalledManifest, type InstallationRef } from "./installations.js";
import type { AppOsApp } from "./trust.js";

export { GrantsUnavailableError } from "./authority.js";
const MAX_LISTENERS = 256;
/** A git checkout deletes a manifest and writes it again at once. One missing for longer was removed. */
const MISSING_MANIFEST_GRACE_MS = 2_000;

const GrantsFileSchema = z.strictObject({
  version: z.literal(1),
  apps: z.array(z.strictObject({
    app: AppIdentitySchema,
    binding: z.string().regex(/^\d{1,32}:\d{1,32}$/),
    scopes: z.array(AppOsScopeSchema).min(1).max(APP_OS_SCOPE_NAMES.length),
    /** The last ending in the directory when this was approved. A later one ends it, also when this file could not be rewritten then. */
    generation: z.number().int().positive().optional(),
  })).max(MAX_APP_GRANTS_APPS).refine(apps => new Set(apps.map(entry => entry.app)).size === apps.length),
});
/** The owner's decision behind a write. Without one, the write ends approvals of removed apps. */
interface Decision { kind: "grant" | "revoke"; owner: string | undefined }
type GrantEntry = z.infer<typeof GrantsFileSchema>["apps"][number];
/** What ended an app: a request to this gateway, another computer's change, or a check that found it missing. */
export type AppRemovalSource = "removed" | "synced" | "missing";
/**
 * Runs `remove` for an absolute path and, when `removed` confirms it, ends the
 * installation ID and the approvals of every app installed at or under that path.
 */
export type AppRemoval = <T>(
  path: string, remove: () => Promise<T>, removed: (result: T) => boolean, source?: AppRemovalSource,
) => Promise<T>;
/**
 * Runs `publish`, which may create a file at an absolute path where there is
 * none. `publish` calls the function it is given once nothing but the rename can
 * stop it. From then until it settles, questions about the app wait. If the
 * file is an app's manifest and `published` says it was created, what belonged
 * to the app that was in the directory before ends with it. If not, nothing
 * changes.
 */
export type AppCreation = <T>(path: string, publish: (confirm: () => Promise<void>) => Promise<T>, published: () => boolean) => Promise<T>;
/** For routes composed without the App OS API. */
export const withoutApprovals: AppRemoval = (_path, remove) => remove();

export class GrantsFullError extends Error {
  constructor() { super("App grants are full"); this.name = "GrantsFullError"; }
}
/** Thrown by `grant`'s `admit` to store nothing and answer with this failure. */
export class GrantRefusedError extends Error {
  constructor(readonly failure: AppOsFailure) { super("App grant refused"); this.name = "GrantRefusedError"; }
}

export interface AppOsGrantStore {
  /** The scopes the owner approved for exactly this installation of the app. */
  scopes(app: AppOsApp): Promise<AppOsScope[]>;
  /** The ID of exactly this installation, for approval requests and for the window of the app. See `InstallationIds`. */
  installation(app: Pick<AppOsApp, "identity" | "binding">): Promise<string>;
  /**
   * `admit` runs inside the serialized write and returns the app to store, or
   * throws. At a limit, entries whose app directory is gone or replaced make room.
   * `owner` is who decided, for the audit line of the committed change.
   */
  grant(admit: () => Promise<AppOsApp>, scope: AppOsScope, owner?: string): Promise<void>;
  /** Works without the app: it may be uninstalled. */
  revoke(identity: string, scope: AppOsScope, owner?: string): Promise<void>;
  list(): Promise<{ identity: string; binding: string; scopes: AppOsScope[] }[]>;
  /** A problem with the approvals never fails the removal. */
  removing: AppRemoval;
  creating: AppCreation;
  /** Ends the IDs and approvals of apps whose manifest or directory stays missing. Never rejects. */
  recheck(): Promise<void>;
  /** Called after a change is on disk. Returns the unsubscribe function. */
  onChanged(listener: (identity: string) => void): () => void;
  /** Settles pending writes, then refuses new ones, except those that end approvals of removed apps. */
  close(): Promise<void>;
}

const same = (left: InstallationRef, right: InstallationRef) => left.app === right.app && left.binding === right.binding;

/** Owner approvals in `system/app-os-grants.json`. Every read is from disk; writes are serialized and atomic. */
export function createAppOsGrantStore(options: { homePath: string }): AppOsGrantStore {
  const path = join(options.homePath, APP_OS_GRANTS_FILE);
  const listeners = new Set<(identity: string) => void>();
  let tail: Promise<void> = Promise.resolve();
  /** Counts completed writes, each of which moves entries of `ended` out of the file. */
  let commits = 0;
  let closed = false;
  /** The bindings with an approval in the file, as last read or written. Null before that. */
  let approvedBindings: ReadonlySet<string> | null = null;
  const approved = (binding: string) => approvedBindings?.has(binding) ?? true;
  const ids = createInstallationIds(options.homePath, () => tail, approved);
  /** Bindings of removed apps, with what removed them, until the file no longer has them. `scopes` refuses them at once. */
  const ended = new Map<string, AppRemovalSource>();
  const stopped = new AbortController();
  let rechecking: Promise<void> | null = null;
  let recheckAgain = false;

  async function read(): Promise<GrantEntry[]> {
    const apps = (await readAuthorityFile(path, MAX_APP_GRANTS_FILE_BYTES, value => GrantsFileSchema.safeParse(value).data))?.apps ?? [];
    approvedBindings = new Set(apps.map(entry => entry.binding));
    return apps;
  }

  const counts = async (entry: GrantEntry) => !ended.has(entry.binding) && (entry.generation ?? 0) >= await ids.endedAt(entry.binding);

  function fits(apps: GrantEntry[]): boolean {
    const value = { version: 1, apps };
    // `atomicWriteJson` writes two-space JSON and a newline. A larger file could not be read back.
    return GrantsFileSchema.safeParse(value).success
      && Buffer.byteLength(`${JSON.stringify(value, null, 2)}\n`) <= MAX_APP_GRANTS_FILE_BYTES;
  }

  async function withoutUninstalled(apps: GrantEntry[], stored: GrantEntry[]): Promise<GrantEntry[]> {
    const locate = createInstallationLocator(options.homePath);
    const kept: GrantEntry[] = [];
    for (const entry of apps) {
      if (!stored.includes(entry) || (await locate(entry)).state !== "gone") kept.push(entry);
    }
    return kept;
  }

  /** What a committed write changed. Scopes that the owner did not revoke ended with their app. */
  function changes(stored: GrantEntry[], apps: GrantEntry[], ending: ReadonlyMap<string, AppRemovalSource>, decided: Decision | undefined): AppOsAuditEvent[] {
    const held = (entries: GrantEntry[], { app, binding }: GrantEntry) =>
      entries.find(entry => entry.app === app && entry.binding === binding)?.scopes ?? [];
    const source = `owner:${decided?.owner ?? "unknown"}`;
    return [
      ...stored.map((entry): AppOsAuditEvent => {
        const scopes = entry.scopes.filter(scope => !held(apps, entry).includes(scope));
        const revoked = decided?.kind === "revoke" && !ending.has(entry.binding);
        return { app: entry.app, scopes, ...(revoked ? { action: "revoked", source } : { action: "ended", source: ending.get(entry.binding) ?? "missing" }) };
      }),
      ...apps.map((entry): AppOsAuditEvent => ({
        app: entry.app, action: "granted", scopes: entry.scopes.filter(scope => !held(stored, entry).includes(scope)), source,
      })),
    ].filter(event => event.scopes.length > 0);
  }

  /**
   * Runs one read-change-write at a time. `change` returns its argument when
   * nothing changes. `removed` ends in this write, also when it is too much to remember.
   */
  async function update(
    change: (apps: GrantEntry[]) => GrantEntry[] | Promise<GrantEntry[]>, decided?: Decision, removed?: ReadonlyMap<string, AppRemovalSource>,
  ): Promise<void> {
    if (closed && !removed) throw new GrantsUnavailableError();
    const run = tail.then(async () => {
      const ending = new Map([...ended, ...removed ?? []]);
      const stored = await read();
      const live = stored.filter(entry => !ending.has(entry.binding));
      const next = await change(live);
      if (next !== live || live.length < stored.length) {
        const apps = fits(next) ? next : await withoutUninstalled(next, stored);
        if (!fits(apps)) throw new GrantsFullError();
        await atomicWriteJson(path, { version: 1, apps });
        approvedBindings = new Set(apps.map(entry => entry.binding));
        const changed = [...stored.filter(entry => !apps.includes(entry)), ...apps.filter(entry => !stored.includes(entry))];
        for (const identity of new Set(changed.map(entry => entry.app))) {
          for (const listener of [...listeners]) {
            try { listener(identity); }
            catch (error: unknown) {
              console.warn("[app-os] grant listener failed", error instanceof Error ? error.name : "UnknownError");
            }
          }
        }
        await auditApprovals(options.homePath, changes(stored, apps, ending, decided));
      }
      commits++;
      for (const binding of ending.keys()) ended.delete(binding);
    });
    // The caller receives the failure; the queue only waits for it to settle.
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Remembers at most as many bindings as the file can hold, those with an approval first. Only the others are left out. */
  function refuse(bindings: string[], source: AppRemovalSource): void {
    for (const binding of bindings.filter(approved)) {
      const spare = ended.size < MAX_APP_GRANTS_APPS ? undefined : [...ended.keys()].find(other => !approved(other));
      if (spare !== undefined) ended.delete(spare);
      ended.set(binding, source);
    }
    for (const binding of bindings) if (ended.size < MAX_APP_GRANTS_APPS && !ended.has(binding)) ended.set(binding, source);
  }

  /**
   * The removal has happened, so a failed write is logged and the approval stays
   * refused through `ended`. It is refused before the ID is renewed, and so on disk.
   */
  async function end(bindings: string[], source: AppRemovalSource): Promise<void> {
    if (bindings.length === 0) return;
    refuse(bindings, source);
    const renewed = ids.end(bindings);
    try { await update(apps => apps, undefined, new Map(bindings.map(binding => [binding, source]))); }
    catch (error: unknown) {
      console.warn("[app-os] approvals of a removed app not ended on disk", error instanceof Error ? error.name : "UnknownError");
    }
    await renewed;
  }

  /** Every installation with an approval or an ID in use. */
  async function installations(): Promise<InstallationRef[]> {
    const refs = await ids.known();
    try { refs.push(...(await read()).filter(entry => !refs.some(ref => same(ref, entry)))); }
    catch (error: unknown) {
      // Logged where it was read. The IDs still end.
      if (!(error instanceof GrantsUnavailableError)) throw error;
    }
    return refs;
  }

  async function bindingsAt(target: string, find: typeof bindingsRemovedWith): Promise<string[]> {
    try { return await find(options.homePath, target, installations); }
    catch (error: unknown) {
      if (!(error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT")) {
        console.warn("[app-os] removed apps unknown", error instanceof Error ? error.name : "UnknownError");
      }
      return [];
    }
  }

  async function missing(entries: InstallationRef[]): Promise<InstallationRef[]> {
    const locate = createInstallationLocator(options.homePath);
    const found: InstallationRef[] = [];
    for (const entry of entries) {
      if (["gone", "no_manifest"].includes((await locate(entry)).state)) found.push(entry);
    }
    return found;
  }

  async function recheckOnce(): Promise<void> {
    try {
      const first = await missing(await installations());
      if (first.length === 0) return;
      await delay(MISSING_MANIFEST_GRACE_MS, undefined, { signal: stopped.signal, ref: false });
      const still = await missing(first);
      if (still.length === 0 || closed) return;
      // A directory that was moved is another app by now, which keeps its ID and its approvals.
      const inUse = (await installations()).filter(entry => !still.some(ref => same(ref, entry)));
      await end(still.map(ref => ref.binding).filter(binding => !inUse.some(entry => entry.binding === binding)), "missing");
      await update(apps => apps.some(entry => still.some(ref => same(ref, entry))) ? apps.filter(entry => !still.some(ref => same(ref, entry))) : apps);
    } catch (error: unknown) {
      // The next start checks again.
      if (!stopped.signal.aborted) console.warn("[app-os] approval check failed", error instanceof Error ? error.name : "UnknownError");
    }
  }

  function recheck(): Promise<void> {
    recheckAgain = true;
    return rechecking ??= (async () => {
      while (recheckAgain && !closed) {
        recheckAgain = false;
        await recheckOnce();
      }
    })().finally(() => { rechecking = null; });
  }

  return {
    async scopes(app) {
      let apps: GrantEntry[];
      let seen: number;
      // As for IDs: what a write during the read took out of `ended` is still in this copy of the file.
      do {
        await ids.settled(app.binding);
        seen = commits;
        apps = await read();
      } while (seen !== commits || ids.isHeld(app.binding));
      const entry = apps.find(candidate => candidate.app === app.identity);
      return entry && entry.binding === app.binding && await counts(entry) ? entry.scopes : [];
    },
    installation: ids.idOf,
    grant(admit, scope, owner) {
      return update(async apps => {
        const app = await admit();
        const current = apps.find(entry => entry.app === app.identity);
        const held = current?.binding === app.binding && await counts(current) ? current.scopes : [];
        if (held.includes(scope)) return apps;
        const generation = await ids.endedAt(app.binding);
        const next = { app: app.identity, binding: app.binding, scopes: [...held, scope], ...(generation > 0 ? { generation } : {}) };
        return current ? apps.map(entry => entry === current ? next : entry) : [...apps, next];
      }, { kind: "grant", owner });
    },
    revoke(identity, scope, owner) {
      return update(apps => !apps.some(entry => entry.app === identity && entry.scopes.includes(scope)) ? apps : apps.flatMap(entry => {
        if (entry.app !== identity) return [entry];
        const scopes = entry.scopes.filter(candidate => candidate !== scope);
        return scopes.length > 0 ? [{ ...entry, scopes }] : [];
      }), { kind: "revoke", owner });
    },
    async list() {
      const found = [];
      for (const entry of await read()) {
        if (await counts(entry)) found.push({ identity: entry.app, binding: entry.binding, scopes: entry.scopes });
      }
      return found;
    },
    async removing(target, remove, removed, source = "removed") {
      const bindings = await bindingsAt(target, bindingsRemovedWith);
      try {
        const result = await remove();
        if (removed(result)) await end(bindings, source);
        return result;
      } finally {
        // Also covers a removal that stopped half way.
        void recheck();
      }
    },
    async creating(target, publish, published) {
      let bindings: string[] = [];
      let release = () => {};
      let over = false;
      const confirm = async () => {
        const found = await bindingsAt(target, bindingCreatedWith);
        // A publish that stopped waiting for this takes no hold.
        if (over) return;
        bindings = found;
        release = ids.hold(found);
      };
      let ending: Promise<void> | undefined;
      try { return await publish(confirm); }
      finally {
        over = true;
        if (published() && await isInstalledManifest(target)) ending = end(bindings, "synced");
        // `end` holds in memory at once. Its write can wait for a grant, and that for this release.
        release();
        await ending;
      }
    },
    recheck,
    onChanged(listener) {
      if (listeners.size >= MAX_LISTENERS) throw new Error("Too many app grant listeners");
      // A wrapper per call, so one function can subscribe twice and unsubscribe once.
      const entry = (identity: string) => listener(identity);
      listeners.add(entry);
      return () => { listeners.delete(entry); };
    },
    async close() {
      closed = true;
      stopped.abort();
      await rechecking;
      await tail;
      listeners.clear();
    },
  };
}
