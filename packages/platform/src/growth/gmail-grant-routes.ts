import { isPilotCohortMember, type PilotCohortPolicy } from '@matrix-os/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import type { PlatformDB } from '../db.js';
import { acquireGmailGrant, releaseGmailGrant } from './gmail-grant-counter.js';
import type { GrowthGates } from './flags.js';
import { authenticateRuntime } from './milestone-runtime-routes.js';
import { growthError } from './waitlist-routes.js';

const GRANT_PATH = '/internal/growth/runtimes/:handle/gmail-grant';
const BODY_LIMIT = 1024;

export function createGmailGrantRoutes(deps: {
  db: PlatformDB; platformSecret: string; gates: GrowthGates; pilot: PilotCohortPolicy;
}): Hono {
  const app = new Hono();
  const limit = bodyLimit({ maxSize: BODY_LIMIT, onError: (c) => growthError(c, 400, 'invalid_request') });
  const owner = createMiddleware<{ Variables: { gmailGrantOwner: string } }>(async (c, next) => {
    const machine = await authenticateRuntime(c, deps.db, deps.platformSecret);
    if (!machine) return growthError(c, 401, 'unauthorized');
    c.set('gmailGrantOwner', machine.clerkUserId);
    return next();
  });
  app.onError((error, c) => {
    console.error('[growth] Gmail grant request failed', error.name);
    return growthError(c, 503, 'unavailable');
  });

  app.post(GRANT_PATH, limit, owner, async (c) => {
    const clerkUserId = c.get('gmailGrantOwner');
    if (deps.pilot.status === 'enabled' && isPilotCohortMember(deps.pilot, clerkUserId)) return c.json({ granted: true });
    if (deps.pilot.status === 'invalid' || !await deps.gates.enabled('gmailPublicAccess', clerkUserId)) {
      return c.json({ granted: false, reason: 'limited_beta' });
    }
    return c.json(await acquireGmailGrant(deps.db, { clerkUserId, at: new Date() }));
  });

  // Disconnect can return an existing slot even when new public grants are paused.
  app.post(`${GRANT_PATH}/release`, limit, owner, async (c) => {
    await releaseGmailGrant(deps.db, { clerkUserId: c.get('gmailGrantOwner') });
    return c.json({ released: true });
  });

  return app;
}
