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

/**
 * Closed list, in report order. The deploy workflow prints only these codes, and
 * the operator reply carries nothing else: no rows, counts, ids or error text.
 */
export const INTEGRATION_CUTOVER_REASONS = [
  'revision_unavailable',
  'installation_state_unreadable',
  'runtime_not_started',
  'routes_not_mounted',
  'figma_client_not_configured',
  'figma_unavailable',
  'posthog_sign_in_unavailable',
  'posthog_us_not_configured',
  'posthog_eu_not_configured',
] as const;
export type IntegrationCutoverReason = typeof INTEGRATION_CUTOVER_REASONS[number];
export interface IntegrationCutoverResult { ready: boolean; reasons: IntegrationCutoverReason[] }

const REQUIRED_ROUTES = [
  ['GET', '/api/mcp-servers/oauth/callback'],
  ['POST', '/internal/containers/:handle/mcp-servers/core/call'],
  ...['/api/integrations', '/internal/containers/:handle/integrations']
    .flatMap(prefix => [['POST', `${prefix}/connect`], ['POST', `${prefix}/call`]]),
] as const;

/** Ready only when no listed condition applies; every condition that applies is reported. */
export async function evaluateIntegrationCutover(
  db: PlatformDB, runtime: IntegrationCutoverRuntime | undefined,
  routes: readonly { method: string; path: string }[],
): Promise<IntegrationCutoverResult> {
  let required: z.infer<typeof Required>;
  try {
    required = await installedIntegrations(db);
  } catch (error: unknown) {
    console.error('[integration-cutover] Installation state unreadable', error instanceof Error ? error.name : 'UnknownError');
    return { ready: false, reasons: ['installation_state_unreadable'] };
  }
  if (!required.posthog && !required.figma && !required.us && !required.eu) return { ready: true, reasons: [] };
  const reasons = new Set<IntegrationCutoverReason>();
  if (!runtime) reasons.add('runtime_not_started');
  if (!REQUIRED_ROUTES.every(([method, path]) => routes.some(route => route.method === method && route.path === path))) {
    reasons.add('routes_not_mounted');
  }
  if (runtime) {
    const { broker } = runtime;
    if (required.figma) {
      // The broker reports Figma unavailable whenever the client is missing; name the client alone then.
      if (!runtime.figmaConfigured) reasons.add('figma_client_not_configured');
      if (!runtime.registered('figma') || (runtime.figmaConfigured && broker.isServiceAvailable?.('figma') !== true)) {
        reasons.add('figma_unavailable');
      }
    }
    if ((required.posthog || required.us || required.eu)
        && (!runtime.registered('posthog_oauth') || broker.isServiceAvailable?.('posthog_oauth') !== true)) {
      reasons.add('posthog_sign_in_unavailable');
    }
    if (required.us && broker.isPostHogRestAvailable?.('us') !== true) reasons.add('posthog_us_not_configured');
    if (required.eu && broker.isPostHogRestAvailable?.('eu') !== true) reasons.add('posthog_eu_not_configured');
  }
  return { ready: reasons.size === 0, reasons: INTEGRATION_CUTOVER_REASONS.filter(reason => reasons.has(reason)) };
}
