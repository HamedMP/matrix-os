import { Hono } from 'hono';
import type { ClerkAuth } from '../clerk-auth.js';
import type { PlatformDB } from '../db.js';
import { createOwnedCloudflareClient } from './cloudflare.js';
import { loadOwnedMachinesConfig, type OwnedMachinesConfig } from './config.js';
import { createOwnedMachineRoutes } from './machine-routes.js';
import { createOwnedOwnerRoutes } from './owner-routes.js';
import type { OwnedRevocationHook } from './repository.js';
import { createOwnedEnrollmentSwitch } from './switches.js';
import { createInlineOwnedTunnelWork } from './inline-tunnel-work.js';
import {
  runOwnedTunnelReconcilePass,
  runOwnedTunnelWorkPass,
  startOwnedTunnelWorker,
  type OwnedTunnelWorker,
} from './tunnel-worker.js';
import { OWNED_REVOCATION_HOOKS } from './revocation-hooks.js';
import { createOwnedSlotActions } from './slot-actions.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';

export interface OwnedMachinesRuntime {
  routes: Hono;
  slotActions?: ReturnType<typeof createOwnedSlotActions>;
  config: OwnedMachinesConfig | null;
  shutdown(): Promise<void>;
}

/**
 * Builds the owned-machines feature once at startup. A disabled feature mounts
 * nothing; a partial configuration mounts routes that answer 503, so owners
 * never see a misconfiguration as a missing computer.
 */
export function createOwnedMachinesRuntime(deps: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  clerkAuth?: ClerkAuth;
  platformJwtSecret: string;
  base: Parameters<typeof loadOwnedMachinesConfig>[1];
  backgroundWorkersEnabled: boolean;
  resolveHandle: (clerkUserId: string) => Promise<string | null>;
  revocationHooks?: readonly OwnedRevocationHook[];
  /** PostHog runtime switches; the env settings above stay the prerequisite. */
  featureFlags?: ServerFeatureFlags;
  log: (route: string, err: unknown) => void;
}): OwnedMachinesRuntime | null {
  const loaded = loadOwnedMachinesConfig(deps.env, deps.base);
  if (loaded.status === 'disabled') return null;
  if (loaded.status === 'misconfigured') {
    console.error(`[owned-machines] disabled: incomplete configuration (${loaded.missing.join(', ')})`);
  }
  const config = loaded.status === 'ready' ? loaded.config : null;
  const cloudflare = config ? createOwnedCloudflareClient(config.cloudflare) : null;
  const revocationHooks = deps.revocationHooks ?? OWNED_REVOCATION_HOOKS;
  const routes = new Hono();
  const enrollmentOpen = createOwnedEnrollmentSwitch(deps.featureFlags);
  const tunnelWork = config && cloudflare ? {
    db: deps.db, cloudflare, hostSuffix: config.hostSuffix, hostPrefix: config.hostPrefix, ingressService: config.ingressService,
    log: (message: string, err?: unknown) => deps.log(message, err),
  } : null;
  // Without a background worker, owner and machine requests drive tunnel work.
  const runTunnelWork = tunnelWork && !deps.backgroundWorkersEnabled ? createInlineOwnedTunnelWork({
    workPass: () => runOwnedTunnelWorkPass({ ...tunnelWork, maxItems: 1 }),
    reconcilePass: (startPage) => runOwnedTunnelReconcilePass(tunnelWork, startPage),
    log: (message, err) => deps.log(message, err),
  }) : undefined;
  routes.route('/', createOwnedMachineRoutes({
    runTunnelWork,
    db: deps.db, config, cloudflare, edgeSecret: deps.env.EDGE_ROUTER_SECRET, enrollmentOpen,
    revocationHooks, log: deps.log,
  }));
  routes.route('/', createOwnedOwnerRoutes({
    db: deps.db, config, clerkAuth: deps.clerkAuth, platformJwtSecret: deps.platformJwtSecret, enrollmentOpen,
    publishableKey: deps.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? null,
    resolveHandle: deps.resolveHandle, revocationHooks, runTunnelWork, log: deps.log,
  }));
  let worker: OwnedTunnelWorker | undefined;
  if (tunnelWork && deps.backgroundWorkersEnabled) worker = startOwnedTunnelWorker(tunnelWork);
  return {
    routes,
    ...(config ? { slotActions: createOwnedSlotActions(deps.db, revocationHooks, runTunnelWork) } : {}),
    config,
    async shutdown() {
      worker?.stop();
      await worker?.drain();
    },
  };
}
