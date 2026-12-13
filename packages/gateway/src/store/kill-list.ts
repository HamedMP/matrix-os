import { createPublicKey, randomUUID, verify } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import type { MiddlewareHandler } from "hono";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { StoreError, StoreKillListSchema, storeKillListPayload, type StoreKillList } from "@matrix-os/contracts/store";
import { installRecordPath } from "./community-installer.js";
import type { StoreKeyring } from "./artifact-verify.js";

/** Spec 2786: a 6 h poll; a failure waits for the next interval (and the last good list stays). */
export const KILL_LIST_INTERVAL_MS = 6 * 60 * 60 * 1000;
const StateSchema = z.strictObject({ sequence: z.number().int().min(0), listingIds: z.array(z.string().max(96)).max(1000) });
type KillState = z.infer<typeof StateSchema>;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function killListPath(homePath: string): string {
  return join(homePath, "data/store-kill-list.json");
}

/** The guard runs on every app asset request: the stored list is cached briefly (and dropped on apply). */
const STATE_TTL_MS = 5_000;
const stateCache = new Map<string, { at: number; state: KillState }>();

async function readState(homePath: string): Promise<KillState> {
  const cached = stateCache.get(homePath);
  if (cached && Date.now() - cached.at < STATE_TTL_MS) return cached.state;
  const state = await readStateFile(homePath);
  if (stateCache.size >= 16) stateCache.clear();
  stateCache.set(homePath, { at: Date.now(), state });
  return state;
}

async function readStateFile(homePath: string): Promise<KillState> {
  try { return StateSchema.parse(JSON.parse(await readFile(killListPath(homePath), "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { sequence: 0, listingIds: [] };
    // A damaged file keeps nothing quarantined but is reported; the next good list replaces it.
    console.warn("[store] kill list state unreadable", error instanceof Error ? error.name : "UnknownError");
    return { sequence: 0, listingIds: [] };
  }
}

/** Verifies the signature against the pinned keyring; any doubt is a refusal. */
export function verifyKillList(list: StoreKillList, keyring: StoreKeyring): boolean {
  const pem = keyring.get(list.keyId);
  if (!pem) return false;
  try { return verify(null, Buffer.from(storeKillListPayload(list)), createPublicKey(pem), Buffer.from(list.signature, "base64url")); }
  catch (error) {
    console.warn("[store] kill list signature check failed", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

/**
 * Accepts a list only when it is signed by a pinned key and its sequence is not older than the one
 * stored, so a forged or replayed list can neither quarantine nor release an app.
 *
 * One sequence names one set of listings. A list at the stored sequence is therefore either the
 * stored list again (`applied`, nothing written) or a different one, which is `rejected`: the
 * stored list stays, and only a list with a higher sequence replaces it.
 */
export async function applyKillList(homePath: string, raw: unknown, keyring: StoreKeyring): Promise<"applied" | "stale" | "rejected"> {
  const parsed = StoreKillListSchema.safeParse(raw);
  if (!parsed.success || !verifyKillList(parsed.data, keyring)) return "rejected";
  const current = await readStateFile(homePath);
  if (parsed.data.sequence < current.sequence) return "stale";
  if (parsed.data.sequence === current.sequence) {
    const stored = new Set(current.listingIds);
    const same = stored.size === new Set(parsed.data.listingIds).size && parsed.data.listingIds.every(id => stored.has(id));
    if (!same) console.warn("[store] kill list names other listings at the stored sequence", parsed.data.sequence);
    return same ? "applied" : "rejected";
  }
  const path = killListPath(homePath);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(tmp, JSON.stringify({ sequence: parsed.data.sequence, listingIds: parsed.data.listingIds }), { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
    renamed = true;
  } finally { if (!renamed) await rm(tmp, { force: true }); }
  stateCache.delete(homePath);
  return "applied";
}

/** The listing ids on the stored kill list. */
export async function quarantinedListings(homePath: string): Promise<ReadonlySet<string>> {
  return new Set((await readState(homePath)).listingIds);
}

/** Whether the app installed at apps/<slug> came from a quarantined listing (by its install record). */
export async function isQuarantined(homePath: string, slug: string): Promise<boolean> {
  if (!SAFE_SLUG.test(slug)) return false;
  const quarantined = await quarantinedListings(homePath);
  if (quarantined.size === 0) return false;
  try {
    const record = JSON.parse(await readFile(installRecordPath(homePath, slug), "utf8")) as { listingId?: unknown };
    return typeof record.listingId === "string" && quarantined.has(record.listingId);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Slugs of installed apps that are quarantined (for My apps). */
export async function quarantinedSlugs(homePath: string): Promise<ReadonlySet<string>> {
  const quarantined = await quarantinedListings(homePath);
  const slugs = new Set<string>();
  if (quarantined.size === 0) return slugs;
  let names: string[] = [];
  try { names = await readdir(join(homePath, "data/store-installs")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  for (const name of names.filter(n => n.endsWith(".json")).slice(0, 2000)) {
    const slug = name.slice(0, -5);
    if (await isQuarantined(homePath, slug)) slugs.add(slug);
  }
  return slugs;
}

const QUARANTINE_PAGE = "<!doctype html><meta charset=\"utf-8\"><title>Removed for safety</title><p>Removed from the Matrix Store for safety. Your data is kept.</p>";

/** Refuses a quarantined app's documents; the owner's data stays untouched. */
export function storeQuarantineGuard(homePath: string): MiddlewareHandler {
  return async (c, next) => {
    let blocked = false;
    try { blocked = await isQuarantined(homePath, c.req.param("slug") ?? ""); }
    catch (error) {
      // Fail closed: an unreadable record for a listed app is not served.
      console.warn("[store] quarantine check failed", error instanceof Error ? error.name : "UnknownError");
      blocked = true;
    }
    if (blocked) return c.html(QUARANTINE_PAGE, 403, { "Cache-Control": "no-store" });
    await next();
  };
}

/** Polls the platform's kill list on start and every 6 h; the timer never keeps the process alive. */
export function createStoreKillListPoller(options: { homePath: string; fetchList: () => Promise<unknown>; keyring: () => Promise<StoreKeyring>; intervalMs?: number }) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const tick = async () => {
    try {
      const outcome = await applyKillList(options.homePath, await options.fetchList(), await options.keyring());
      if (outcome === "rejected") console.warn("[store] kill list rejected (bad shape, signature or sequence)");
    } catch (error) {
      console.warn("[store] kill list poll failed", error instanceof StoreError ? error.code : error instanceof Error ? error.name : "UnknownError");
    } finally {
      if (!stopped) { timer = setTimeout(() => void tick(), options.intervalMs ?? KILL_LIST_INTERVAL_MS); timer.unref?.(); }
    }
  };
  return {
    start(): void { if (!timer && !stopped) { timer = setTimeout(() => void tick(), 0); timer.unref?.(); } },
    stop(): void { stopped = true; if (timer) clearTimeout(timer); timer = null; },
  };
}
