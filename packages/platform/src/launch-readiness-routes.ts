import { Hono } from 'hono';
import { z } from 'zod/v4';
import { timingSafeTokenEquals } from './platform-token.js';
import type { LaunchReadinessService } from './launch-readiness.js';

const CutoverCheck = z.tuple([z.literal('integration-cutover')]);
const Revision = z.string().max(63).regex(/^[a-z][a-z0-9-]*-[a-z0-9]+$/);

export function createLaunchReadinessRoutes(options: {
  service: LaunchReadinessService;
  platformSecret: string;
  revision?: string;
  checkIntegrationCutover?: () => Promise<boolean>;
}): Hono {
  const app = new Hono();

  app.get('/launch-readiness', async (c) => {
    if (!options.platformSecret) {
      return c.json({ error: 'Platform admin not configured' }, 503);
    }
    const token = parseBearerToken(c.req.header('authorization'));
    if (!timingSafeTokenEquals(token, options.platformSecret)) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const check = c.req.queries('check');
    if (check !== undefined) {
      c.header('Cache-Control', 'no-store');
      const revision = Revision.safeParse(options.revision);
      try {
        if (CutoverCheck.safeParse(check).success && revision.success && await options.checkIntegrationCutover?.() === true) {
          return c.json({ status: 'ok', revision: revision.data });
        }
      } catch (error: unknown) {
        console.error('[launch-readiness] Integration cutover check failed', error instanceof Error ? error.name : 'UnknownError');
      }
      return c.json({ error: 'Launch readiness unavailable' }, 503);
    }

    try {
      return c.json(await options.service.getReport());
    } catch (err: unknown) {
      console.error(
        '[launch-readiness] Failed to build operator readiness report:',
        err instanceof Error ? err.message : String(err),
      );
      return c.json({ error: 'Launch readiness unavailable' }, 503);
    }
  });

  return app;
}

function parseBearerToken(header: string | undefined): string | undefined {
  if (!header?.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length);
}
