import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod/v4";
import { AppIdentitySchema } from "@matrix-os/contracts";
import {
  APP_OS_SCOPE_NAMES, AppOsScopeSchema, MAX_APP_GRANTS_APPS, MAX_APP_GRANTS_FILE_BYTES, type AppOsFailure, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { atomicWriteJson } from "../state-ops.js";
import { bindingsRemovedWith, createInstallationLocator } from "./installations.js";
import type { AppOsApp } from "./trust.js";

export const APP_OS_GRANTS_FILE = "system/app-os-grants.json";
const MAX_LISTENERS = 256;
/** A git checkout deletes a manifest and writes it again at once. One missing for longer was removed. */
const MISSING_MANIFEST_GRACE_MS = 2_000;

const GrantsFileSchema = z.strictObject({
  version: z.literal(1),
  apps: z.array(z.strictObject({
    app: AppIdentitySchema,
    binding: z.string().regex(/^\d{1,32}:\d{1,32}$/),
    scopes: z.array(AppOsScopeSchema).min(1).max(APP_OS_SCOPE_NAMES.length),
  })).max(MAX_APP_GRANTS_APPS).refine(apps => new Set(apps.map(entry => entry.app)).size === apps.length),
});
type GrantEntry = z.infer<typeof GrantsFileSchema>["apps"][number];
/**
 * Runs `remove` for an absolute path and, when `removed` confirms it, ends the
 * approvals of every app installed at or under that path.
 */
export type AppRemoval = <T>(path: string, remove: () => Promise<T>, removed: (result: T) => boolean) => Promise<T>;
/** For routes composed without the App OS API. */
export const withoutApprovals: AppRemoval = (_path, remove) => remove();

/** The file is unreadable or malformed. It is never replaced automatically. */
export class GrantsUnavailableError extends Error {
  constructor() { super("App grants are unavailable"); this.name = "GrantsUnavailableError"; }
}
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
  /**
   * `admit` runs inside the serialized write and returns the app to store, or
   * throws. At a limit, entries whose app directory is gone or replaced make room.
   */
  grant(admit: () => Promise<AppOsApp>, scope: AppOsScope): Promise<void>;
  /** Works without the app: it may be uninstalled. */
  revoke(identity: string, scope: AppOsScope): Promise<void>;
  list(): Promise<{ identity: string; binding: string; scopes: AppOsScope[] }[]>;
  /** A problem with the approvals never fails the removal. */
  removing: AppRemoval;
  /** Ends the approvals of the app whose manifest at this absolute path was deleted, or is about to be created anew. */
  manifestGone(path: string): Promise<void>;
  /** Ends the approvals of apps whose manifest or directory stays missing. Never rejects. */
  recheck(): Promise<void>;
  /** Called after a change is on disk. Returns the unsubscribe function. */
  onChanged(listener: (identity: string) => void): () => void;
  /** Settles pending writes, then refuses new ones, except those that end approvals of removed apps. */
  close(): Promise<void>;
}

/** Owner approvals in `system/app-os-grants.json`. Every read is from disk; writes are serialized and atomic. */
export function createAppOsGrantStore(options: { homePath: string }): AppOsGrantStore {
  const path = join(options.homePath, APP_OS_GRANTS_FILE);
  const listeners = new Set<(identity: string) => void>();
  let tail: Promise<void> = Promise.resolve();
  let closed = false;
  /** Bindings of removed apps until the file no longer has them. `scopes` refuses them at once. */
  const ended = new Set<string>();
  const stopped = new AbortController();
  let rechecking: Promise<void> | null = null;
  let recheckAgain = false;

  async function read(): Promise<GrantEntry[]> {
    try {
      await lstat(path);
    } catch (error: unknown) {
      if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
      console.warn("[app-os] grants unreadable", error instanceof Error ? error.name : "UnknownError");
      throw new GrantsUnavailableError();
    }
    let value: unknown;
    try { value = (await readBoundedJsonFileWithIdentity(path, MAX_APP_GRANTS_FILE_BYTES))?.value; }
    catch (error: unknown) {
      console.warn("[app-os] grants unreadable", error instanceof Error ? error.name : "UnknownError");
      throw new GrantsUnavailableError();
    }
    const parsed = GrantsFileSchema.safeParse(value);
    if (!parsed.success) {
      console.warn("[app-os] grants file is malformed");
      throw new GrantsUnavailableError();
    }
    return parsed.data.apps;
  }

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

  /** Runs one read-change-write at a time. `change` returns its argument when nothing changes. */
  async function update(change: (apps: GrantEntry[]) => GrantEntry[] | Promise<GrantEntry[]>, afterClose = false): Promise<void> {
    if (closed && !afterClose) throw new GrantsUnavailableError();
    const run = tail.then(async () => {
      const ending = [...ended];
      const stored = await read();
      const live = stored.filter(entry => !ending.includes(entry.binding));
      const next = await change(live);
      if (next !== live || live.length < stored.length) {
        const apps = fits(next) ? next : await withoutUninstalled(next, stored);
        if (!fits(apps)) throw new GrantsFullError();
        await atomicWriteJson(path, { version: 1, apps });
        const changed = [...stored.filter(entry => !apps.includes(entry)), ...apps.filter(entry => !stored.includes(entry))];
        for (const identity of new Set(changed.map(entry => entry.app))) {
          for (const listener of [...listeners]) {
            try { listener(identity); }
            catch (error: unknown) {
              console.warn("[app-os] grant listener failed", error instanceof Error ? error.name : "UnknownError");
            }
          }
        }
      }
      for (const binding of ending) ended.delete(binding);
    });
    // The caller receives the failure; the queue only waits for it to settle.
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /** The removal has happened, so a failed write is logged and the approval stays refused through `ended`. */
  async function end(bindings: string[]): Promise<void> {
    if (bindings.length === 0) return;
    for (const binding of bindings) {
      if (ended.size >= MAX_APP_GRANTS_APPS) ended.delete(ended.values().next().value!);
      ended.add(binding);
    }
    try { await update(apps => apps, true); }
    catch (error: unknown) {
      console.warn("[app-os] approvals of a removed app not ended on disk", error instanceof Error ? error.name : "UnknownError");
    }
  }

  async function bindingsAt(target: string): Promise<string[]> {
    try { return await bindingsRemovedWith(options.homePath, target, read); }
    catch (error: unknown) {
      if (!(error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT")) {
        console.warn("[app-os] removed apps unknown", error instanceof Error ? error.name : "UnknownError");
      }
      return [];
    }
  }

  async function missing(entries: GrantEntry[]): Promise<GrantEntry[]> {
    const locate = createInstallationLocator(options.homePath);
    const found: GrantEntry[] = [];
    for (const entry of entries) {
      if (["gone", "no_manifest"].includes((await locate(entry)).state)) found.push(entry);
    }
    return found;
  }

  async function recheckOnce(): Promise<void> {
    try {
      const first = await missing(await read());
      if (first.length === 0) return;
      await delay(MISSING_MANIFEST_GRACE_MS, undefined, { signal: stopped.signal, ref: false });
      await update(async apps => {
        const still = await missing(apps.filter(entry => first.some(({ app, binding }) => entry.app === app && entry.binding === binding)));
        return still.length === 0 ? apps : apps.filter(entry => !still.includes(entry));
      });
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
      const entry = (await read()).find(candidate => candidate.app === app.identity);
      return entry && entry.binding === app.binding && !ended.has(entry.binding) ? entry.scopes : [];
    },
    grant(admit, scope) {
      return update(async apps => {
        const app = await admit();
        const current = apps.find(entry => entry.app === app.identity);
        const held = current?.binding === app.binding ? current.scopes : [];
        if (held.includes(scope)) return apps;
        const next = { app: app.identity, binding: app.binding, scopes: [...held, scope] };
        return current ? apps.map(entry => entry === current ? next : entry) : [...apps, next];
      });
    },
    revoke(identity, scope) {
      return update(apps => !apps.some(entry => entry.app === identity && entry.scopes.includes(scope)) ? apps : apps.flatMap(entry => {
        if (entry.app !== identity) return [entry];
        const scopes = entry.scopes.filter(candidate => candidate !== scope);
        return scopes.length > 0 ? [{ ...entry, scopes }] : [];
      }));
    },
    async list() {
      return (await read()).filter(entry => !ended.has(entry.binding)).map(({ app, ...entry }) => ({ identity: app, ...entry }));
    },
    async removing(target, remove, removed) {
      const bindings = await bindingsAt(target);
      try {
        const result = await remove();
        if (removed(result)) await end(bindings);
        return result;
      } finally {
        // Also covers a removal that stopped half way.
        void recheck();
      }
    },
    async manifestGone(manifest) { await end(await bindingsAt(manifest)); },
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
