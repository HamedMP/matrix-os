import { Hono } from 'hono';
import { z } from 'zod/v4';
import { timingSafeTokenEquals } from './platform-token.js';
import type { LaunchReadinessService } from './launch-readiness.js';
import { INTEGRATION_CUTOVER_REASONS, type IntegrationCutoverResult } from './integration-cutover-readiness.js';

const CutoverCheck = z.tuple([z.literal('integration-cutover')]);
const Revision = z.string().max(63).regex(/^[a-z][a-z0-9-]*-[a-z0-9]+$/);
const CutoverResult = z.object({ ready: z.boolean(), reasons: z.array(z.unknown()).max(INTEGRATION_CUTOVER_REASONS.length * 2) });
const UNAVAILABLE = { error: 'Launch readiness unavailable' } as const;

export function createLaunchReadinessRoutes(options: {
  service: LaunchReadinessService;
  platformSecret: string;
  revision?: string;
  checkIntegrationCutover?: () => Promise<IntegrationCutoverResult>;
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
      if (!CutoverCheck.safeParse(check).success) return c.json(UNAVAILABLE, 503);
      const revision = Revision.safeParse(options.revision);
      let result: z.infer<typeof CutoverResult> | undefined;
      try {
        const parsed = CutoverResult.safeParse(await options.checkIntegrationCutover?.());
        if (parsed.success) result = parsed.data;
        else console.error('[launch-readiness] Integration cutover check returned no result');
      } catch (error: unknown) {
        console.error('[launch-readiness] Integration cutover check failed', error instanceof Error ? error.name : 'UnknownError');
      }
      if (!result) return c.json(UNAVAILABLE, 503);
      const reported = result.reasons;
      // Only the operator reaches this point; it gets fixed codes from the closed list and nothing else.
      const reasons = INTEGRATION_CUTOVER_REASONS.filter(reason =>
        reason === 'revision_unavailable' ? !revision.success : reported.includes(reason));
      if (revision.success && result.ready && reported.length === 0) {
        return c.json({ status: 'ok', revision: revision.data });
      }
      if (reasons.length === 0) return c.json(UNAVAILABLE, 503);
      console.error('[launch-readiness] Integration cutover not ready:', reasons.join(','));
      return c.json({ ...UNAVAILABLE, reasons }, 503);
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
