import type { FleetPanel, FleetPanelResponse } from '@matrix-os/contracts/fleet-admin';
import type { PlatformDB } from '../db.js';
import type { HetznerClient } from '../customer-vps-hetzner.js';
import type { HostdClient } from '../substrates/hostd-client.js';
import type { MetalHostsRepository } from '../substrates/metal-hosts-repository.js';
import type { FleetClerkAdapter, FleetPostHogAdapter } from './adapters.js';
import { FLEET_EXTERNAL_TIMEOUT_MS } from './adapters.js';
import { FleetAdminError } from './errors.js';
import { readUsage, readVmSeries } from './read-model.js';

/**
 * Spec 2731 §4 item 3 (ENG-623): one VM detail panel per request, so each
 * external call is isolated: a slow Stripe never blocks Clerk. Results are
 * cached briefly in a bounded LRU; reads of Clerk, Stripe and PostHog data
 * are recorded in the PII access log.
 */

export const FLEET_PANEL_CACHE_MAX = 500;
export const FLEET_PANEL_CACHE_TTL_MS = 60_000;

export interface FleetStripeCharge {
  id: string;
  amountMinor: number;
  amountRefundedMinor: number;
  currency: string;
  status: string;
  createdAt: string;
  disputed: boolean;
}

export interface FleetStripeReader {
  listCharges(customerId: string, signal: AbortSignal): Promise<FleetStripeCharge[]>;
}

export interface FleetPanelMachine {
  machineId: string;
  ownerClerkUserId: string;
  substrate: string;
  hostId: string | null;
  metalVmId: string | null;
  hetznerServerId: number | null;
}

export interface FleetPanelDeps {
  db: PlatformDB;
  clerk?: FleetClerkAdapter;
  posthog?: FleetPostHogAdapter;
  stripe?: FleetStripeReader;
  hetzner?: Pick<HetznerClient, 'getServer' | 'getServerCpuMetrics'>;
  hostd?: { hosts: Pick<MetalHostsRepository, 'get'>; clientFor: (host: { id: string; apiUrl: string }) => Pick<HostdClient, 'getVm'> };
  now?: () => Date;
}

interface CacheEntry { value: FleetPanelResponse; at: number }

const PII_PANELS: ReadonlySet<FleetPanel> = new Set(['clerk', 'stripe', 'posthog']);

export function createFleetPanels(deps: FleetPanelDeps) {
  const now = deps.now ?? (() => new Date());
  const cache = new Map<string, CacheEntry>();

  function cached(key: string): FleetPanelResponse | null {
    const entry = cache.get(key);
    if (!entry) return null;
    if (now().getTime() - entry.at > FLEET_PANEL_CACHE_TTL_MS) {
      cache.delete(key);
      return null;
    }
    return entry.value;
  }

  function remember(key: string, value: FleetPanelResponse): void {
    cache.delete(key);
    cache.set(key, { value, at: now().getTime() });
    while (cache.size > FLEET_PANEL_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  const signal = () => AbortSignal.timeout(FLEET_EXTERNAL_TIMEOUT_MS);
  const need = <T>(dep: T | undefined): T => {
    if (dep === undefined) throw new FleetAdminError('unavailable');
    return dep;
  };

  async function compute(panel: FleetPanel, machine: FleetPanelMachine): Promise<FleetPanelResponse> {
    switch (panel) {
      case 'usage':
        return { panel, ...(await readUsage(deps.db, machine.machineId, machine.ownerClerkUserId, now())) };
      case 'metrics': {
        if (machine.substrate === 'metal') return { panel, points: await readVmSeries(deps.db, machine.machineId, now()) };
        const hetzner = need(deps.hetzner);
        if (machine.hetznerServerId === null || !hetzner.getServerCpuMetrics) return { panel, points: [] };
        const end = now();
        const series = await hetzner.getServerCpuMetrics(machine.hetznerServerId, {
          start: new Date(end.getTime() - 24 * 60 * 60_000), end, stepSeconds: 300,
        });
        return {
          panel,
          points: series.slice(0, 500).map((p) => ({ at: p.at, cpuPercent: p.cpuPercent, actualMiB: null, availableMiB: null, psiSome10: null })),
        };
      }
      case 'live': {
        if (machine.substrate === 'metal') {
          const hostd = need(deps.hostd);
          if (!machine.hostId || !machine.metalVmId) return { panel, substrate: 'metal', state: null, detail: {} };
          const host = await hostd.hosts.get(machine.hostId);
          if (!host) return { panel, substrate: 'metal', state: null, detail: {} };
          const vm = await hostd.clientFor(host).getVm(machine.metalVmId, signal());
          return {
            panel, substrate: 'metal', state: vm.state,
            detail: { bootMiB: vm.bootMiB, maxMiB: vm.maxMiB, diskGiB: vm.diskGiB, chVersion: vm.chVersion, updatedAt: vm.updatedAt },
          };
        }
        const hetzner = need(deps.hetzner);
        if (machine.hetznerServerId === null) return { panel, substrate: 'vps', state: null, detail: {} };
        const server = await hetzner.getServer(machine.hetznerServerId);
        return { panel, substrate: 'vps', state: server?.status ?? null, detail: {} };
      }
      case 'clerk': {
        const user = await need(deps.clerk).getUser(machine.ownerClerkUserId, signal());
        if (!user) throw new FleetAdminError('not_found');
        return { panel, ...user };
      }
      case 'posthog':
        return { panel, ...(await need(deps.posthog).summary(machine.ownerClerkUserId, signal())) };
      case 'stripe': {
        const customer = await deps.db.executor.selectFrom('billing_customers').select('stripe_customer_id')
          .where('clerk_user_id', '=', machine.ownerClerkUserId).executeTakeFirst();
        const subscriptions = await deps.db.executor.selectFrom('billing_subscriptions')
          .select(['stripe_subscription_id', 'plan_slug', 'status', 'current_period_end', 'price_unit_amount_minor', 'price_currency'])
          .where('clerk_user_id', '=', machine.ownerClerkUserId)
          .orderBy('latest_event_created_at', 'desc').limit(20).execute();
        const charges = customer ? await need(deps.stripe).listCharges(customer.stripe_customer_id, signal()) : [];
        return {
          panel,
          customerId: customer?.stripe_customer_id ?? null,
          subscriptions: subscriptions.map((s) => ({
            id: s.stripe_subscription_id, planSlug: s.plan_slug, status: s.status, currentPeriodEnd: s.current_period_end,
            unitAmountMinor: s.price_unit_amount_minor, currency: s.price_currency,
          })),
          charges: charges.slice(0, 10),
        };
      }
    }
  }

  return {
    async read(panel: FleetPanel, machine: FleetPanelMachine, actorId: string): Promise<FleetPanelResponse> {
      if (PII_PANELS.has(panel)) {
        await deps.db.executor.insertInto('fleet_admin_detail_views').values({
          actor_clerk_user_id: actorId, machine_id: machine.machineId,
          target_owner_clerk_user_id: machine.ownerClerkUserId, panel: panel as 'clerk' | 'stripe' | 'posthog', at: now(),
        }).execute();
      }
      // Cache by role-independent key only for data every permitted viewer may
      // see; the route has already checked the panel's permission.
      const key = `${panel}:${machine.machineId}`;
      const hit = cached(key);
      if (hit) return hit;
      let value: FleetPanelResponse;
      try {
        value = await compute(panel, machine);
      } catch (err: unknown) {
        if (err instanceof FleetAdminError) throw err;
        throw new FleetAdminError('unavailable', { cause: err });
      }
      remember(key, value);
      return value;
    },
    get cacheSize() { return cache.size; },
  };
}

export type FleetPanels = ReturnType<typeof createFleetPanels>;
