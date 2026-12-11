import type { Context, Hono } from 'hono';
import type { MatrixTelemetryEvent } from '@matrix-os/observability/events';
import type { PlatformDB } from '../db.js';
import type { ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { createClerkVerifiedEmailReader } from './clerk-email.js';
import { loadGrowthConfig } from './config.js';
import { createGrowthGates } from './flags.js';
import { ensureFreeRegion } from './regions-repository.js';
import { createWaitlistRoutes } from './waitlist-routes.js';

/**
 * WS-16 platform composition (spec 2793 §9): one call from `main.ts`. With the
 * Studio v2 growth umbrella off, nothing is mounted and nothing is seeded, so
 * behaviour is exactly today's.
 */
export interface RegisterGrowthDeps {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  resolveUserId: (c: Context) => Promise<string | null>;
  capture?: (event: MatrixTelemetryEvent, properties: Record<string, string | number | boolean>, options: { distinctId: string }) => void;
  flags?: ServerFeatureFlags;
  log?: (message: string) => void;
}

export function registerGrowthRoutes(app: Hono<any>, deps: RegisterGrowthDeps): void {
  const log = deps.log ?? ((message: string) => console.warn(message));
  const gates = createGrowthGates({ env: deps.env, ...(deps.flags ? { flags: deps.flags } : {}) });
  if (!gates.umbrellaOn) return;
  const loaded = loadGrowthConfig(deps.env);
  if (!loaded.ok) {
    log(`[growth] disabled; invalid settings: ${loaded.invalid.join(', ')}`);
    return;
  }
  const { config } = loaded;
  let seeding = false;
  const retryDefaultSeed = () => {
    if (seeding) return;
    seeding = true;
    void ensureFreeRegion(deps.db, { ...config.defaultRegion, cap: config.defaultRegionCap })
      .catch((error: unknown) => log(`[growth] region seed failed: ${error instanceof Error ? error.name : 'unknown'}`))
      .finally(() => { seeding = false; });
  };
  retryDefaultSeed();
  const maxProvisionAttempts = Number(deps.env.CUSTOMER_VPS_MAX_PROVISION_ATTEMPTS) || undefined;
  app.route('/', createWaitlistRoutes({
    db: deps.db, config, env: deps.env, retryDefaultSeed, gates, resolveUserId: deps.resolveUserId,
    ...(config.clerkSecretKey ? { emails: createClerkVerifiedEmailReader({ secretKey: config.clerkSecretKey }) } : {}),
    ...(deps.capture ? { telemetry: { capture: (event, distinctId, properties) => deps.capture!(event, properties, { distinctId }) } } : {}),
    ...(maxProvisionAttempts ? { maxProvisionAttempts } : {}),
  }));
}
