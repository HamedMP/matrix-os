import { getPostHogConfig, type PostHogConfig } from '@matrix-os/observability';
import { sql } from 'kysely';
import { getAccountDeletionAdmission, withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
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
  // The receipt acknowledges the owner's milestone. Serialize queue admission
  // so concurrent reports cannot overfill it, even when delivery has stopped.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended('growth:milestone-analytics-capacity', 0))`.execute(trx.executor);
  const { rows: [size] } = await sql<{ count: number }>`
    SELECT count(*)::int AS count FROM (
      SELECT 1 FROM growth_milestone_analytics_outbox LIMIT ${MAX_QUEUE_ROWS}
    ) AS queued
  `.execute(trx.executor);
  if (size!.count + input.events.length > MAX_QUEUE_ROWS) {
    console.warn('[growth] milestone analytics discarded', 'queue_full', input.events.length);
    return;
  }
  await trx.executor.insertInto('growth_milestone_analytics_outbox').values(input.events.map(({ event, properties }) => ({
    clerk_user_id: input.distinctId, event, properties, occurred_at: input.occurredAt, next_at: input.queuedAt.toISOString(),
  }))).execute();
}

type LeasedEvent = {
  id: string; clerk_user_id: string; event: MilestoneAnalyticsEvent; occurred_at: Date | string;
  properties: EventProperties; lease_token: string; attempts: number;
};

type DeliveryOutcome = boolean | 'rejected';
type Sender = (event: MilestoneAnalyticsDelivery) => Promise<DeliveryOutcome>;
const MAX_QUEUE_ROWS = 10_000;
const MAX_ATTEMPTS = 16;
const RETENTION_MS = 30 * 86_400_000;
const BATCH_SIZE = 20;
const LEASE_MS = 60_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 60 * 60_000;

/** Lease one row at a time so another process can resume a crashed worker's delivery. */
export async function dispatchMilestoneAnalytics(db: PlatformDB, input: {
  send?: Sender;
  signal: AbortSignal; env?: NodeJS.ProcessEnv; now?: () => Date;
}): Promise<number> {
  const now = input.now ?? (() => new Date());
  let delivered = 0;
  for (let index = 0; index < BATCH_SIZE && !input.signal.aborted; index += 1) {
    const leaseAt = now();
    const { rows: [row] } = await sql<LeasedEvent>`
      UPDATE growth_milestone_analytics_outbox
      SET lease_token = gen_random_uuid(),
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
    const deleteLease = (database = db) => database.executor.deleteFrom('growth_milestone_analytics_outbox')
      .where('id', '=', row.id).where('lease_token', '=', row.lease_token);
    const updateLease = (database = db) => database.executor.updateTable('growth_milestone_analytics_outbox')
      .where('id', '=', row.id).where('lease_token', '=', row.lease_token);
    const defer = (delay: number, database = db) => updateLease(database).set({ lease_token: null, next_at: new Date(now().getTime() + delay).toISOString() })
      .execute();
    const discard = async (reason: 'retention' | 'rejection' | 'retry_limit') => {
      // A deletion can be accepted while the provider is responding. Fence a
      // terminal discard against acceptance, without holding the lock over HTTP.
      await withAccountDeletionOwnerLock(db, row.clerk_user_id, async (trx, current) => {
        if (!current.newWorkAllowed) {
          await defer(RETRY_MAX_MS, trx);
          return;
        }
        const deleted = await deleteLease(trx).returning('id').executeTakeFirst();
        if (deleted) console.warn('[growth] milestone analytics discarded', reason, row.event);
      }, input.env);
    };
    if (!admission.newWorkAllowed) {
      // Confirmed account erasure owns removal. A cancellation resumes the same event id.
      await defer(RETRY_MAX_MS);
      continue;
    }
    if (leaseAt.getTime() - new Date(row.occurred_at).getTime() >= RETENTION_MS) {
      await discard('retention');
      continue;
    }
    if (row.attempts >= MAX_ATTEMPTS) {
      // A worker can stop during its final delivery, before recording the response.
      await discard('retry_limit');
      continue;
    }
    if (!input.send) {
      await defer(RETRY_MAX_MS);
      continue;
    }
    const attempt = row.attempts + 1;
    const started = await updateLease().set({ attempts: attempt }).returning('id').executeTakeFirst();
    if (!started) continue;
    let sent: DeliveryOutcome = false;
    try {
      sent = await input.send({
        event: row.event, id: row.id, distinctId: row.clerk_user_id,
        occurredAt: new Date(row.occurred_at), properties: row.properties,
      });
    } catch (error: unknown) {
      console.warn('[growth] milestone analytics delivery failed', error instanceof Error ? error.name : 'unknown');
    }
    if (sent === true) {
      const deleted = await deleteLease().returning('id').executeTakeFirst();
      if (deleted) delivered += 1;
    } else if (sent === 'rejected' || attempt >= MAX_ATTEMPTS) {
      await discard(sent === 'rejected' ? 'rejection' : 'retry_limit');
    } else {
      await defer(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempt - 1)));
    }
  }
  return delivered;
}

/** The durable queue acknowledges the ingestion response before removing an event. */
export function createMilestoneAnalyticsSender(
  env: NodeJS.ProcessEnv, config: PostHogConfig | null = getPostHogConfig(env), fetchImpl: typeof fetch = fetch,
): Sender | undefined {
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
    // A malformed/oversized event will not become valid on retry. Auth,
    // throttling and upstream failures can recover while the row is retained.
    if ([400, 413, 422].includes(response.status)) return 'rejected';
    return response.ok;
  };
}
