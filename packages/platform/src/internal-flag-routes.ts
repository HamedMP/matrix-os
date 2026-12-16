/**
 * Runtime switches a customer runtime may read for its own owner (spec 2797 →
 * Integration wiring → Flag). The gateway has no PostHog key; it asks here with
 * its machine bearer, and the platform evaluates the flag for the machine's
 * owner. Only flags listed below are readable. Any failure answers "off".
 */
import { Hono } from 'hono';
import { z } from 'zod/v4';
import type { PlatformDB } from './db.js';
import { getRunningUserMachineForBearer } from './db.js';
import { PLATFORM_FEATURE_FLAGS, resolveRuntimeSwitch, type ServerFeatureFlags } from './feature-flags/server-flags.js';
import { matchRuntimeBearerForHandle } from './runtime-auth.js';

const Handle = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

/** Flags a runtime may read, by URL name. Each one fails closed. */
const RUNTIME_READABLE_FLAGS = new Set(['blackboard-shell']);

export interface InternalFlagRouteDeps {
  /** Matches the runtime bearer for this handle (hosted or owned machine) and returns the machine owner, or null. */
  authenticate(handle: string, bearer: string | undefined): Promise<{ clerkUserId: string } | null>;
  /** Evaluates the blackboard-shell runtime switch for an owner. */
  resolve(clerkUserId: string): Promise<boolean>;
}

export function createInternalFlagRoutes(deps: InternalFlagRouteDeps): Hono {
  const app = new Hono();
  app.get('/:flag', async (c) => {
    const handle = Handle.safeParse(c.req.param('handle'));
    if (!handle.success) return c.json({ error: 'Invalid request' }, 400);
    const header = c.req.header('authorization');
    const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    let owner: { clerkUserId: string } | null;
    try {
      owner = await deps.authenticate(handle.data, bearer);
    } catch (error) {
      console.error('[internal-flags] Runtime authentication failed:', error instanceof Error ? error.name : 'unknown');
      return c.json({ error: 'Unauthorized' }, 401);
    }
    if (!owner) return c.json({ error: 'Unauthorized' }, 401);
    if (!RUNTIME_READABLE_FLAGS.has(c.req.param('flag'))) return c.json({ error: 'Not found' }, 404);
    try {
      return c.json({ enabled: (await deps.resolve(owner.clerkUserId)) === true });
    } catch (error) {
      console.error('[internal-flags] Flag evaluation failed:', error instanceof Error ? error.name : 'unknown');
      return c.json({ enabled: false });
    }
  });
  return app;
}

/** Production wiring: the same machine-bearer match the internal integration routes use, and the shared runtime switch. */
export function createPlatformInternalFlagRoutes(options: { db: PlatformDB; platformSecret: string; featureFlags: ServerFeatureFlags | undefined }): Hono {
  return createInternalFlagRoutes({
    async authenticate(handle, bearer) {
      const matched = await matchRuntimeBearerForHandle(options.db, handle, bearer, options.platformSecret);
      if (!matched) return null;
      const machine = await getRunningUserMachineForBearer(options.db, handle, matched.ownedMachineId);
      return machine?.clerkUserId ? { clerkUserId: machine.clerkUserId } : null;
    },
    resolve: (clerkUserId) => resolveRuntimeSwitch(
      options.featureFlags,
      { flag: PLATFORM_FEATURE_FLAGS.blackboardShell, whenUnconfigured: false, whenUnknown: false },
      { distinctId: clerkUserId },
    ),
  });
}
