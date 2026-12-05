import { randomBytes } from 'node:crypto';
import type { PlatformDB } from '../db.js';
import { OwnedCloudflareError, type OwnedCloudflareClient } from './cloudflare.js';
import {
  claimOwnedTunnelWork,
  deferOwnedTunnelWork,
  getOwnedMachineLink,
  lapseUndeliveredOwnedEnrollments,
  markOwnedTunnelDeleted,
  markOwnedTunnelReady,
  purgeExpiredOwnedEnrollments,
  queueStaleOwnedTunnelReclaim,
  recordOwnedTunnelCreated,
  type OwnedTunnelClaim,
  type OwnedTunnelWorkItem,
} from './repository.js';

export const OWNED_TUNNEL_RECLAIM_AFTER_MS = 14 * 86_400_000;
const LEASE_MS = 120_000;
const BATCH = 10;
const MAX_CREATE_ATTEMPTS = 10;
const ORPHAN_MIN_AGE_MS = 3_600_000;
const ORPHAN_SCAN_PAGES = 20;
const ORPHAN_PAGE_SIZE = 50;
export const OWNED_TUNNEL_NAME_PREFIX = 'matrix-owned-';

/**
 * Tunnel names carry the host prefix, so environments sharing one Cloudflare
 * account (preview and production) never adopt or reconcile each other's tunnels.
 */
export function ownedTunnelNamePrefix(hostPrefix = ''): string {
  return `${hostPrefix}${OWNED_TUNNEL_NAME_PREFIX}`;
}

export function ownedTunnelName(machineId: string, hostPrefix = ''): string {
  return `${ownedTunnelNamePrefix(hostPrefix)}${machineId}`;
}

function backoffMs(attempts: number): number {
  return Math.min(600_000, 5_000 * 2 ** Math.min(attempts, 7)) + Math.floor(Math.random() * 1_000);
}

export interface OwnedTunnelWorkerDeps {
  db: PlatformDB;
  cloudflare: OwnedCloudflareClient;
  hostSuffix: string;
  hostPrefix?: string;
  ingressService: string;
  now?: () => Date;
  /** Most items one pass handles (default 10). */
  maxItems?: number;
  log?: (message: string, err?: unknown) => void;
}

function describe(err: unknown): string {
  if (err instanceof OwnedCloudflareError) return `${err.operation}:${err.status}`;
  return err instanceof Error ? err.name : 'UnknownError';
}

async function createTunnel(deps: OwnedTunnelWorkerDeps, item: OwnedTunnelWorkItem, claim: OwnedTunnelClaim): Promise<void> {
  const name = ownedTunnelName(item.machineId, deps.hostPrefix);
  let tunnelId = item.tunnelId;
  let hostname = item.tunnelHostname;
  if (!tunnelId || !hostname) {
    const existing = await deps.cloudflare.findTunnelByName(name);
    const tunnel = existing ?? await deps.cloudflare.createTunnel(name);
    tunnelId = tunnel.id;
    hostname = `${deps.hostPrefix ?? ''}${randomBytes(8).toString('hex')}.${deps.hostSuffix}`;
    if (!(await recordOwnedTunnelCreated(deps.db, { machineId: item.machineId, tunnelId, tunnelHostname: hostname, claim }))) {
      // Revoked, re-claimed or lease lost: the current claim holder or the reconciler owns it now.
      return;
    }
  }
  await deps.cloudflare.configureTunnel(tunnelId, hostname, deps.ingressService);
  await deps.cloudflare.ensureDnsRecord(hostname, tunnelId);
  await markOwnedTunnelReady(deps.db, item.machineId, claim);
}

async function deleteTunnel(deps: OwnedTunnelWorkerDeps, item: OwnedTunnelWorkItem, claim: OwnedTunnelClaim): Promise<void> {
  if (item.tunnelHostname) await deps.cloudflare.deleteDnsRecord(item.tunnelHostname);
  if (item.tunnelId) await deps.cloudflare.deleteTunnel(item.tunnelId);
  await markOwnedTunnelDeleted(deps.db, item.machineId, claim);
}

/**
 * One pass over due tunnel work. Items are claimed one at a time as they
 * start, so each lease covers only that item's provider calls. Each item
 * fails independently.
 */
export async function runOwnedTunnelWorkPass(deps: OwnedTunnelWorkerDeps): Promise<number> {
  let handled = 0;
  const maxItems = Math.min(deps.maxItems ?? BATCH, BATCH);
  for (; handled < maxItems; handled += 1) {
    const now = deps.now?.() ?? new Date();
    const [item] = await claimOwnedTunnelWork(deps.db, { now, limit: 1, leaseMs: LEASE_MS });
    if (!item) break;
    const claim: OwnedTunnelClaim = { claimId: item.claimId, now: deps.now?.() ?? new Date() };
    try {
      if (item.tunnelState === 'pending') await createTunnel(deps, item, { ...claim, now: deps.now?.() ?? new Date() });
      else await deleteTunnel(deps, item, { ...claim, now: deps.now?.() ?? new Date() });
    } catch (err: unknown) {
      deps.log?.(`[owned-machines] tunnel ${item.tunnelState} failed (${describe(err)})`, err);
      const retryable = !(err instanceof OwnedCloudflareError) || err.retryable;
      const giveUp = item.tunnelState === 'pending' && (!retryable || item.attempts >= MAX_CREATE_ATTEMPTS);
      await deferOwnedTunnelWork(deps.db, {
        machineId: item.machineId,
        nextAttemptAt: new Date(now.getTime() + backoffMs(item.attempts)),
        failed: giveUp,
        claim,
      });
    }
  }
  return handled;
}

/**
 * Hourly: reclaim tunnels of machines offline past the window, purge old
 * enrollment codes, and delete provider tunnels no live link references.
 * The orphan scan is bounded per pass and resumes at `startPage`; it returns
 * the page the next pass starts at (1 after a full sweep).
 */
export async function runOwnedTunnelReconcilePass(deps: OwnedTunnelWorkerDeps, startPage = 1): Promise<number> {
  const now = deps.now?.() ?? new Date();
  await queueStaleOwnedTunnelReclaim(deps.db, {
    offlineBefore: new Date(now.getTime() - OWNED_TUNNEL_RECLAIM_AFTER_MS), now, limit: 100,
  });
  await lapseUndeliveredOwnedEnrollments(deps.db, now, 100);
  await purgeExpiredOwnedEnrollments(deps.db, new Date(now.getTime() - 2 * 86_400_000), 500);
  const namePrefix = ownedTunnelNamePrefix(deps.hostPrefix);
  for (let page = startPage; page < startPage + ORPHAN_SCAN_PAGES; page += 1) {
    const tunnels = await deps.cloudflare.listTunnelsPage(page, ORPHAN_PAGE_SIZE);
    for (const tunnel of tunnels) {
      if (!tunnel.name.startsWith(namePrefix)) continue;
      if (!tunnel.createdAt || now.getTime() - tunnel.createdAt.getTime() < ORPHAN_MIN_AGE_MS) continue;
      const machineId = tunnel.name.slice(namePrefix.length);
      // A production reconciler must not treat a prefixed preview tunnel as its own orphan.
      if (!/^[0-9a-f-]{36}$/.test(machineId)) continue;
      const link = await getOwnedMachineLink(deps.db, machineId);
      const referenced = link && !link.revokedAt && link.tunnelId === tunnel.id;
      if (referenced || (link && link.tunnelState === 'pending' && !link.tunnelId)) continue;
      try {
        await deps.cloudflare.deleteTunnel(tunnel.id);
      } catch (err: unknown) {
        deps.log?.(`[owned-machines] orphan tunnel delete failed (${describe(err)})`, err);
      }
    }
    if (tunnels.length < ORPHAN_PAGE_SIZE) return 1;
  }
  return startPage + ORPHAN_SCAN_PAGES;
}

export interface OwnedTunnelWorker {
  stop(): void;
  drain(): Promise<void>;
}

export function startOwnedTunnelWorker(deps: OwnedTunnelWorkerDeps & {
  workIntervalMs?: number;
  reconcileIntervalMs?: number;
}): OwnedTunnelWorker {
  let stopped = false;
  let running: Promise<unknown> | undefined;
  // A due cleanup is remembered and runs right after the current pass, so
  // frequent tunnel work can never starve it.
  let reconcileDue = false;
  let nextOrphanPage = 1;
  const reconcilePass = async () => { nextOrphanPage = await runOwnedTunnelReconcilePass(deps, nextOrphanPage); };
  const run = (pass: () => Promise<unknown>, label: string) => {
    if (stopped || running) return;
    const current = pass()
      .catch((err: unknown) => deps.log?.(`[owned-machines] ${label} pass failed (${describe(err)})`, err))
      .finally(() => {
        if (running !== current) return;
        running = undefined;
        if (reconcileDue && !stopped) {
          reconcileDue = false;
          run(reconcilePass, 'reconcile');
        }
      });
    running = current;
  };
  const work = setInterval(() => run(() => runOwnedTunnelWorkPass(deps), 'tunnel'), deps.workIntervalMs ?? 5_000);
  const reconcile = setInterval(() => {
    if (running) reconcileDue = true;
    else run(reconcilePass, 'reconcile');
  }, deps.reconcileIntervalMs ?? 3_600_000);
  work.unref?.();
  reconcile.unref?.();
  return {
    stop() {
      stopped = true;
      clearInterval(work);
      clearInterval(reconcile);
    },
    drain() {
      return (running ?? Promise.resolve()).then(() => undefined);
    },
  };
}
