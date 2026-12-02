import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { AppIdentitySchema } from "@matrix-os/contracts";
import {
  APP_OS_SCOPE_NAMES, AppOsScopeSchema, MAX_APP_GRANTS_APPS, MAX_APP_GRANTS_FILE_BYTES, type AppOsFailure, type AppOsScope,
} from "@matrix-os/contracts/app-os";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { atomicWriteJson } from "../state-ops.js";
import { appDirectoryBindings, directoryBinding, type AppOsApp } from "./trust.js";

export const APP_OS_GRANTS_FILE = "system/app-os-grants.json";
const MAX_LISTENERS = 256;

const GrantsFileSchema = z.strictObject({
  version: z.literal(1),
  apps: z.array(z.strictObject({
    app: AppIdentitySchema,
    binding: z.string().regex(/^\d{1,32}:\d{1,32}$/),
    scopes: z.array(AppOsScopeSchema).min(1).max(APP_OS_SCOPE_NAMES.length),
  })).max(MAX_APP_GRANTS_APPS).refine(apps => new Set(apps.map(entry => entry.app)).size === apps.length),
});
type GrantEntry = z.infer<typeof GrantsFileSchema>["apps"][number];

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
  list(): Promise<{ identity: string; scopes: AppOsScope[] }[]>;
  /** Called after a change is on disk. Returns the unsubscribe function. */
  onChanged(listener: (identity: string) => void): () => void;
  /** Settles pending writes, then refuses new ones. */
  close(): Promise<void>;
}

/** Owner approvals in `system/app-os-grants.json`. Every read is from disk; writes are serialized and atomic. */
export function createAppOsGrantStore(options: { homePath: string }): AppOsGrantStore {
  const path = join(options.homePath, APP_OS_GRANTS_FILE);
  const listeners = new Set<(identity: string) => void>();
  let tail: Promise<void> = Promise.resolve();
  let closed = false;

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

  /**
   * Asks for the directory, not for the app: an app with a broken manifest or a
   * duplicate slug does not resolve, and is still installed.
   */
  async function withoutUninstalled(apps: GrantEntry[], keep: string): Promise<GrantEntry[]> {
    const directory = join(options.homePath, "apps");
    const kept: GrantEntry[] = [];
    // Read only when needed: an identity that is a slug names no directory.
    let installed: Set<string> | null = null;
    for (const entry of apps) {
      if (entry.app === keep || await directoryBinding(join(directory, entry.app)) === entry.binding
        || (installed ??= await appDirectoryBindings(directory)).has(entry.binding)) kept.push(entry);
    }
    return kept;
  }

  /** Runs one read-change-write at a time. `change` returns null when nothing changes. */
  async function update(change: (apps: GrantEntry[]) => Promise<{ apps: GrantEntry[]; identity: string } | null>): Promise<void> {
    if (closed) throw new GrantsUnavailableError();
    const run = tail.then(async () => {
      const next = await change(await read());
      if (!next) return;
      const { identity } = next;
      const apps = fits(next.apps) ? next.apps : await withoutUninstalled(next.apps, identity);
      if (!fits(apps)) throw new GrantsFullError();
      await atomicWriteJson(path, { version: 1, apps });
      for (const listener of [...listeners]) {
        try { listener(identity); }
        catch (error: unknown) {
          console.warn("[app-os] grant listener failed", error instanceof Error ? error.name : "UnknownError");
        }
      }
    });
    // The caller receives the failure; the queue only waits for it to settle.
    tail = run.then(() => undefined, () => undefined);
    return run;
  }

  return {
    async scopes(app) {
      const entry = (await read()).find(candidate => candidate.app === app.identity);
      return entry && entry.binding === app.binding ? entry.scopes : [];
    },
    grant(admit, scope) {
      return update(async apps => {
        const app = await admit();
        const current = apps.find(entry => entry.app === app.identity);
        const held = current?.binding === app.binding ? current.scopes : [];
        if (held.includes(scope)) return null;
        const next = { app: app.identity, binding: app.binding, scopes: [...held, scope] };
        return { identity: app.identity, apps: current ? apps.map(entry => entry === current ? next : entry) : [...apps, next] };
      });
    },
    revoke(identity, scope) {
      return update(async apps => {
        if (!apps.some(entry => entry.app === identity && entry.scopes.includes(scope))) return null;
        return { identity, apps: apps.flatMap(entry => {
          if (entry.app !== identity) return [entry];
          const scopes = entry.scopes.filter(candidate => candidate !== scope);
          return scopes.length > 0 ? [{ ...entry, scopes }] : [];
        }) };
      });
    },
    async list() {
      return (await read()).map(({ app, scopes }) => ({ identity: app, scopes }));
    },
    onChanged(listener) {
      if (listeners.size >= MAX_LISTENERS) throw new Error("Too many app grant listeners");
      // A wrapper per call, so one function can subscribe twice and unsubscribe once.
      const entry = (identity: string) => listener(identity);
      listeners.add(entry);
      return () => { listeners.delete(entry); };
    },
    async close() {
      closed = true;
      await tail;
      listeners.clear();
    },
  };
}
