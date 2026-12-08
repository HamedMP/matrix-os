import { getPostHogConfig, type PostHogConfig } from '@matrix-os/observability';
import { sql } from 'kysely';
import { getAccountDeletionAdmission } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { createInternalGrowthClassifier } from './internal-analytics.js';

export type MilestoneAnalyticsEvent = 'matrix_agent_started' | 'matrix_agent_task_completed' | 'matrix_activated' | 'matrix_week2_return';

type EventProperties = Record<string, string | number | boolean>;
type PendingEvent = { event: MilestoneAnalyticsEvent; properties: EventProperties };
export type MilestoneAnalyticsDelivery = PendingEvent & { id: string; distinctId: string; occurredAt: Date };

/** Call inside the transaction that records the milestone and its receipt. */
export async function enqueueMilestoneAnalytics(trx: PlatformDB, input: {
  distinctId: string; occurredAt: string; queuedAt: Date; events: PendingEvent[];
}): Promise<void> {
  if (!input.events.length) return;
  await trx.executor.insertInto('growth_milestone_analytics_outbox').values(input.events.map(({ event, properties }) => ({
    clerk_user_id: input.distinctId, event, properties, occurred_at: input.occurredAt, next_at: input.queuedAt.toISOString(),
  }))).execute();
}

type LeasedEvent = {
  id: string; clerk_user_id: string; event: MilestoneAnalyticsEvent; occurred_at: Date | string;
  properties: EventProperties; lease_token: string; attempts: number;
};

const BATCH_SIZE = 20;
const LEASE_MS = 60_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 60 * 60_000;

/** Lease one row at a time so another process can resume a crashed worker's delivery. */
export async function dispatchMilestoneAnalytics(db: PlatformDB, input: {
  send: (event: MilestoneAnalyticsDelivery) => Promise<boolean>;
  signal: AbortSignal; env?: NodeJS.ProcessEnv; now?: () => Date;
}): Promise<number> {
  const now = input.now ?? (() => new Date());
  let delivered = 0;
  for (let index = 0; index < BATCH_SIZE && !input.signal.aborted; index += 1) {
    const leaseAt = now();
    const { rows: [row] } = await sql<LeasedEvent>`
      UPDATE growth_milestone_analytics_outbox
      SET lease_token = gen_random_uuid(), attempts = LEAST(attempts + 1, 16),
        next_at = ${new Date(leaseAt.getTime() + LEASE_MS).toISOString()}::timestamptz
      WHERE id = (
        SELECT id FROM growth_milestone_analytics_outbox
        WHERE next_at <= ${leaseAt.toISOString()}::timestamptz
        ORDER BY next_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      RETURNING *
    `.execute(db.executor);
    if (!row) break;
    const admission = await getAccountDeletionAdmission(db, row.clerk_user_id, input.env);
    const owner = db.executor.deleteFrom('growth_milestone_analytics_outbox')
      .where('id', '=', row.id).where('lease_token', '=', row.lease_token);
    if (!admission.newWorkAllowed) {
      await owner.execute();
      continue;
    }
    let sent = false;
    try {
      sent = await input.send({
        event: row.event, id: row.id, distinctId: row.clerk_user_id,
        occurredAt: new Date(row.occurred_at), properties: row.properties,
      });
    } catch (error: unknown) {
      console.warn('[growth] milestone analytics delivery failed', error instanceof Error ? error.name : 'unknown');
    }
    if (sent) {
      await owner.execute();
      delivered += 1;
    } else {
      const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (row.attempts - 1));
      await db.executor.updateTable('growth_milestone_analytics_outbox')
        .set({ lease_token: null, next_at: new Date(now().getTime() + delay).toISOString() })
        .where('id', '=', row.id).where('lease_token', '=', row.lease_token).execute();
    }
  }
  return delivered;
}

/** The durable queue acknowledges the ingestion response before removing an event. */
export function createMilestoneAnalyticsSender(
  env: NodeJS.ProcessEnv, config: PostHogConfig | null = getPostHogConfig(env), fetchImpl: typeof fetch = fetch,
): ((event: MilestoneAnalyticsDelivery) => Promise<boolean>) | undefined {
  if (!config) return undefined;
  const classify = createInternalGrowthClassifier(env, 3_000);
  const host = (config.host ?? 'https://us.i.posthog.com').replace(/\/+$/, '');
  return async ({ distinctId, event, id, occurredAt, properties }) => {
    const internal = await classify(event, distinctId);
    const response = await fetchImpl(`${host}/batch/`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: config.token, batch: [{
        event, distinct_id: distinctId, uuid: id, timestamp: occurredAt.toISOString(),
        properties: { ...properties, service: 'matrix-platform', $geoip_disable: true,
          ...(internal === undefined ? {} : { $set: { matrix_internal: internal } }),
        },
      }] }),
    });
    await response.body?.cancel();
    return response.ok;
  };
}
