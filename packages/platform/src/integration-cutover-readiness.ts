import { sql } from 'kysely';
import { z } from 'zod/v4';
import type { PlatformDB } from './db.js';

export interface IntegrationCutoverRuntime {
  registered(serviceId: string): boolean;
  figmaConfigured: boolean;
  broker: {
    isServiceAvailable?(serviceId: string): boolean;
    isPostHogRestAvailable?(region: 'us' | 'eu'): boolean;
  };
}

const Tables = z.object({ legacy: z.boolean(), managed: z.boolean() });
const Required = z.object({ posthog: z.boolean(), figma: z.boolean(), us: z.boolean(), eu: z.boolean() });

/** Both tables are optional on a fresh deployment. Never return row data to the operator. */
async function installedIntegrations(db: PlatformDB) {
  return db.kysely.transaction().setIsolationLevel('repeatable read').execute(async trx => {
    await sql`SET TRANSACTION READ ONLY`.execute(trx);
    await sql`SET LOCAL statement_timeout = '5000ms'`.execute(trx);
    const tables = Tables.parse((await sql`
      SELECT to_regclass('connected_services') IS NOT NULL AS legacy,
             to_regclass('custom_mcp_servers') IS NOT NULL AS managed
    `.execute(trx)).rows[0]);
    const empty = sql`SELECT NULL::text AS kind WHERE FALSE`;
    const legacy = tables.legacy ? sql`
      SELECT service AS kind FROM connected_services
      WHERE service IN ('posthog', 'figma') AND status <> 'revoked' AND pipedream_account_id <> ''
    ` : empty;
    // A reconnect can leave the row disabled. Discovery survives a previously completed grant.
    const managed = tables.managed ? sql`
      SELECT preset_id AS kind FROM custom_mcp_servers
      WHERE preset_id IN ('posthog_oauth', 'posthog_rest_us', 'posthog_rest_eu', 'figma_rest')
        AND (discovered_at IS NOT NULL OR status = 'ready')
    ` : empty;
    return Required.parse((await sql`
      SELECT coalesce(bool_or(kind IN ('posthog', 'posthog_oauth')), false) AS posthog,
             coalesce(bool_or(kind IN ('figma', 'figma_rest')), false) AS figma,
             coalesce(bool_or(kind = 'posthog_rest_us'), false) AS us,
             coalesce(bool_or(kind = 'posthog_rest_eu'), false) AS eu
      FROM (${legacy} UNION ALL ${managed}) AS installations
    `.execute(trx)).rows[0]);
  });
}

export async function isIntegrationCutoverReady(
  db: PlatformDB, runtime: IntegrationCutoverRuntime | undefined,
  routes: readonly { method: string; path: string }[],
): Promise<boolean> {
  const required = await installedIntegrations(db);
  if (!required.posthog && !required.figma && !required.us && !required.eu) return true;
  if (!runtime) return false;
  const mounted = (method: string, path: string) => routes.some(route => route.method === method && route.path === path);
  if (!mounted('GET', '/api/mcp-servers/oauth/callback')
      || !mounted('POST', '/internal/containers/:handle/mcp-servers/core/call')) return false;
  for (const prefix of ['/api/integrations', '/internal/containers/:handle/integrations']) {
    if (!mounted('POST', `${prefix}/connect`) || !mounted('POST', `${prefix}/call`)) return false;
  }
  const { broker } = runtime;
  if (required.figma && (!runtime.registered('figma') || !runtime.figmaConfigured
      || broker.isServiceAvailable?.('figma') !== true)) return false;
  if ((required.posthog || required.us || required.eu)
      && (!runtime.registered('posthog_oauth') || broker.isServiceAvailable?.('posthog_oauth') !== true)) return false;
  return (!required.us || broker.isPostHogRestAvailable?.('us') === true)
    && (!required.eu || broker.isPostHogRestAvailable?.('eu') === true);
}
