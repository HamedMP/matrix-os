import { Hono } from 'hono';
import { sql } from 'kysely';
import type { PlatformDB } from './db.js';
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

export interface IntegrationCutoverRuntime {
  registered(serviceId: string): boolean;
}

const Tables = z.object({ legacy: z.boolean(), managed: z.boolean() });

async function installedIntegrations(db: PlatformDB) {
  return db.kysely.transaction().setIsolationLevel('repeatable read').execute(async trx => {
    await sql`SET TRANSACTION READ ONLY`.execute(trx);
    await sql`SET LOCAL statement_timeout = '5000ms'`.execute(trx);
    const tables = Tables.parse((await sql`
      SELECT to_regclass('connected_services') IS NOT NULL AS legacy,
             to_regclass('custom_mcp_servers') IS NOT NULL AS managed
    `.execute(trx)).rows[0]);
    if (tables.legacy && (await sql`
      SELECT 1 FROM connected_services WHERE service = 'posthog' AND status <> 'revoked'
        AND pipedream_account_id <> '' LIMIT 1
    `.execute(trx)).rows.length) return true;
    return tables.managed && (await sql`
      SELECT 1 FROM custom_mcp_servers WHERE preset_id = 'posthog_oauth'
        AND (discovered_at IS NOT NULL OR status = 'ready') LIMIT 1
    `.execute(trx)).rows.length > 0;
  });
}

export async function isIntegrationCutoverReady(
  db: PlatformDB, runtime: IntegrationCutoverRuntime | undefined,
  routes: readonly { method: string; path: string }[],
): Promise<boolean> {
  const required = await installedIntegrations(db);
  if (!required) return true;
  if (!runtime?.registered('posthog_oauth')) return false;
  const mounted = (method: string, path: string) => routes.some(route => route.method === method && route.path === path);
  if (!mounted('GET', '/api/mcp-servers/oauth/callback')
      || !mounted('POST', '/internal/containers/:handle/mcp-servers/core/call')) return false;
  for (const prefix of ['/api/integrations', '/internal/containers/:handle/integrations']) {
    if (!mounted('POST', `${prefix}/connect`) || !mounted('POST', `${prefix}/call`)) return false;
  }
  return true;
}
