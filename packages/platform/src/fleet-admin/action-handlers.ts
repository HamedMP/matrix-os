import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { FleetAction, FleetActionType } from '@matrix-os/contracts/fleet-admin';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { FleetAdminError } from './errors.js';
import { ResizeMachineRequestSchema } from '../customer-vps-schema.js';
import { FLEET_COMP_ID_PREFIX, lockAddMonthScope } from './comp-expiry.js';
import { cancelOutstandingBillingRuntimeActions, enqueueBillingRuntimeAction } from '../billing-runtime-action-store.js';
import type { FleetActionRecord } from './action-store.js';

/**
 * Spec 2731 §5.2 and §7.2 (ENG-623): what each action checks before the
 * actor confirms, and what it does after. Prepare reads only; it never
 * changes anything. Execute either runs inside the action's database
 * transaction (`db` actions, so the change and its audit commit together) or
 * calls one external system with an idempotency key (`external` actions).
 */

export const DEFAULT_REFUND_MAX_MINOR = 50_000;
export const DEFAULT_REFUND_DAILY_MAX_MINOR = 100_000;
export const COMP_OVERRIDE_DAYS = 30;
export const STRIPE_CREDIT_COOLDOWN_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

export interface FleetStripeCharge {
  id: string;
  customerId: string | null;
  amountMinor: number;
  amountRefundedMinor: number;
  currency: string;
  status: string;
  disputed: boolean;
  createdAt: string;
}

/** The Stripe operations fleet actions use. Every mutation takes an idempotency key and carries the action id as metadata. */
export interface FleetStripeActions {
  retrieveCharge(chargeId: string): Promise<FleetStripeCharge | null>;
  createRefund(input: { chargeId: string; amountMinor: number; reason: string; actionId: string; idempotencyKey: string }): Promise<FleetStripeRefund>;
  createCredit(input: { customerId: string; amountMinor: number; currency: string; actionId: string; idempotencyKey: string }): Promise<{ id: string }>;
  /** Refunds of the charge carrying this action id, for crash recovery. */
  findRefund(chargeId: string, actionId: string): Promise<FleetStripeRefund | null>;
  /** The customer balance transaction carrying this action id, created at or after `since`. */
  findCredit(customerId: string, actionId: string, since: Date): Promise<{ id: string } | null>;
}

/** Stripe's refund status: only `succeeded` means the customer has the money back. */
export type FleetStripeRefundStatus = 'succeeded' | 'pending' | 'requires_action' | 'failed' | 'canceled';
export interface FleetStripeRefund { id: string; status: FleetStripeRefundStatus }

/**
 * What an external call reports. `pending` means it was accepted but has no
 * final answer yet: the action stays executing and the reconciler reads it
 * again later. `failed` is a final failure the provider reported.
 */
export interface ExternalOutcome {
  resultCode?: string;
  externalRef?: string;
  outcome?: 'succeeded' | 'pending' | 'failed';
}

/** Maps a Stripe refund status to the action outcome. */
export function refundOutcome(refund: FleetStripeRefund): ExternalOutcome {
  if (refund.status === 'succeeded') return { resultCode: 'refunded', externalRef: refund.id, outcome: 'succeeded' };
  if (refund.status === 'failed' || refund.status === 'canceled') return { resultCode: `refund_${refund.status}`, externalRef: refund.id, outcome: 'failed' };
  return { resultCode: 'refund_pending', externalRef: refund.id, outcome: 'pending' };
}

export interface FleetClerkActions {
  setBanned(clerkUserId: string, banned: boolean): Promise<void>;
}

/** Runtime lifecycle operations, each fenced on the machine's state by the existing substrate and VPS paths. */
export interface FleetLifecycle {
  wake(machineId: string): Promise<'running' | 'starting'>;
  sleep(machineId: string): Promise<'suspended' | 'suspend_requested'>;
  resize(machineId: string, serverType: string): Promise<void>;
  destroy(machineId: string): Promise<void>;
}

export interface FleetActionDeps {
  db: PlatformDB;
  now: () => Date;
  lifecycle?: FleetLifecycle;
  stripe?: FleetStripeActions;
  clerk?: FleetClerkActions;
  /** True only for a current, non-guest member of the internal org. */
  isStaffCandidate(clerkUserId: string): Promise<boolean>;
  refundMaxMinor: number;
  refundDailyMaxMinor: number;
}

export interface PreparedPlan {
  targetKind: FleetActionRecord['targetKind'];
  targetId: string;
  targetOwnerClerkUserId: string | null;
  title: string;
  lines: string[];
  confirmText: string | null;
  amountMinor: number | null;
  currency: string | null;
}

export type ExecutionPlan =
  | { kind: 'db'; run(trx: PlatformDB, action: FleetActionRecord): Promise<{ resultCode?: string; externalRef?: string }> }
  | { kind: 'external'; run(action: FleetActionRecord): Promise<ExternalOutcome> };

export interface FleetActionHandler<A extends FleetAction = FleetAction> {
  prepare(action: A, deps: FleetActionDeps): Promise<PreparedPlan>;
  execute(action: A, deps: FleetActionDeps): ExecutionPlan;
  /** For an interrupted external call: the outcome if it can be read back, else null (unknown). */
  recover?(action: A, record: FleetActionRecord, deps: FleetActionDeps): Promise<ExternalOutcome | null>;
  /**
   * True when `recover` cannot read the outcome back and repeats the call
   * instead (ban and unban). The reconciler then runs it only inside the retry
   * window, like any other retry.
   */
  recoverRepeatsCall?: boolean;
  /**
   * Runs inside the claim transaction, before anything external happens:
   * re-checks limits that other actions could have used up since prepare.
   * Returns a refusal code, or null to proceed. Take any lock it needs here.
   */
  guardClaim?(action: A, trx: PlatformDB, record: FleetActionRecord, deps: FleetActionDeps): Promise<FleetAdminError['code'] | null>;
}

/** Serializes claims that share a limit, across platform instances, for the claim transaction. */
export async function lockClaimScope(trx: PlatformDB, scope: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`.execute(trx.executor);
}

/** Months covered by one billing period, or null for an interval a monthly credit cannot be derived from. */
export function monthsPerPeriod(interval: string | null, count: number | null): number | null {
  const periods = count ?? 1;
  if (!Number.isSafeInteger(periods) || periods < 1) return null;
  if (interval === 'month' || interval === 'monthly') return periods;
  if (interval === 'year' || interval === 'annual') return 12 * periods;
  return null;
}

async function recentCredit(trx: PlatformDB, clerkUserId: string, since: Date, excludeActionId: string | null): Promise<boolean> {
  let q = trx.executor.selectFrom('fleet_admin_actions').select('action_id')
    .where('type', '=', 'billing.add_month').where('status', 'in', ['executing', 'succeeded'])
    .where('target_id', '=', clerkUserId).where('created_at', '>=', since);
  if (excludeActionId) q = q.where('action_id', '!=', excludeActionId);
  return Boolean(await q.executeTakeFirst());
}

/** A live subscription the comp would override, or a free owner: either makes a comp wrong. */
async function compBlocked(trx: PlatformDB, clerkUserId: string): Promise<boolean> {
  const entitlement = await trx.executor.selectFrom('billing_entitlements').select('source')
    .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
  if (!entitlement || entitlement.source === 'free') return true;
  const live = await trx.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id')
    .where('clerk_user_id', '=', clerkUserId).where('status', 'in', ['active', 'trialing', 'past_due']).executeTakeFirst();
  return Boolean(live);
}

const need = <T>(dep: T | undefined): T => {
  if (dep === undefined) throw new FleetAdminError('unavailable');
  return dep;
};

const money = (minor: number, currency: string) => `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`;

interface MachineFacts {
  machineId: string;
  handle: string;
  clerkUserId: string;
  substrate: string;
  status: string;
  serverType: string | null;
  freeOwner: boolean;
}

async function machineFacts(db: PlatformDB, machineId: string, now: Date): Promise<MachineFacts> {
  const rows = await sql<{ machine_id: string; handle: string; clerk_user_id: string; substrate: string; status: string; server_type: string | null; free_owner: boolean }>`
    SELECT m.machine_id, m.handle, m.clerk_user_id, m.substrate, m.status, m.server_type,
      (EXISTS (SELECT 1 FROM billing_entitlements e WHERE e.clerk_user_id = m.clerk_user_id AND e.source = 'free')
        AND NOT EXISTS (SELECT 1 FROM billing_entitlement_overrides o WHERE o.clerk_user_id = m.clerk_user_id
          AND o.revoked_at IS NULL AND (o.expires_at IS NULL OR o.expires_at > ${now.toISOString()}))) AS free_owner
    FROM user_machines m WHERE m.machine_id = ${machineId} AND m.deleted_at IS NULL
  `.execute(db.executor);
  const r = rows.rows[0];
  if (!r) throw new FleetAdminError('not_found');
  return {
    machineId: r.machine_id, handle: r.handle, clerkUserId: r.clerk_user_id, substrate: r.substrate,
    status: r.status, serverType: r.server_type, freeOwner: r.free_owner,
  };
}

function machinePlan(m: MachineFacts, title: string, extra: Partial<PreparedPlan> = {}): PreparedPlan {
  return {
    targetKind: 'machine', targetId: m.machineId, targetOwnerClerkUserId: m.clerkUserId,
    title, lines: [`Computer ${m.handle} (${m.substrate}, ${m.status})`],
    confirmText: null, amountMinor: null, currency: null, ...extra,
  };
}

async function primaryHandle(db: PlatformDB, clerkUserId: string): Promise<string> {
  const row = await db.executor.selectFrom('user_machines').select('handle')
    .where('clerk_user_id', '=', clerkUserId).where('deleted_at', 'is', null)
    .orderBy(sql`CASE WHEN runtime_slot = 'primary' THEN 0 ELSE 1 END`).executeTakeFirst();
  return row?.handle ?? clerkUserId;
}

function userPlan(clerkUserId: string, title: string, lines: string[], extra: Partial<PreparedPlan> = {}): PreparedPlan {
  return {
    targetKind: 'user', targetId: clerkUserId, targetOwnerClerkUserId: clerkUserId, title, lines,
    confirmText: null, amountMinor: null, currency: null, ...extra,
  };
}

type HandlerMap = { [T in FleetActionType]: FleetActionHandler<Extract<FleetAction, { type: T }>> };

export const FLEET_ACTION_HANDLERS: HandlerMap = {
  'vm.wake': {
    async prepare(a, deps) {
      const m = await machineFacts(deps.db, a.machineId, deps.now());
      if (m.substrate !== 'metal' || m.status !== 'suspended' || !m.freeOwner) throw new FleetAdminError('conflict');
      return machinePlan(m, `Wake ${m.handle}`);
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async () => ({ resultCode: await need(deps.lifecycle).wake(a.machineId) }),
    }),
  },
  'vm.sleep': {
    async prepare(a, deps) {
      const m = await machineFacts(deps.db, a.machineId, deps.now());
      // Only free metal runtimes sleep; paid runtimes never do (spec 2691).
      if (m.substrate !== 'metal' || m.status !== 'running' || !m.freeOwner) throw new FleetAdminError('conflict');
      return machinePlan(m, `Put ${m.handle} to sleep`);
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async () => ({ resultCode: await need(deps.lifecycle).sleep(a.machineId) }),
    }),
  },
  'vm.resize': {
    async prepare(a, deps) {
      const m = await machineFacts(deps.db, a.machineId, deps.now());
      if (m.substrate !== 'vps' || m.status !== 'running') throw new FleetAdminError('conflict');
      if (!ResizeMachineRequestSchema.safeParse({ serverType: a.serverType }).success) throw new FleetAdminError('invalid_request');
      if (m.serverType === a.serverType) throw new FleetAdminError('conflict');
      const plan = machinePlan(m, `Resize ${m.handle}`);
      plan.lines.push(`From ${m.serverType ?? 'unknown'} to ${a.serverType}`);
      return plan;
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async () => { await need(deps.lifecycle).resize(a.machineId, a.serverType); return { resultCode: 'resize_started' }; },
    }),
  },
  'vm.destroy': {
    async prepare(a, deps) {
      const m = await machineFacts(deps.db, a.machineId, deps.now());
      const plan = machinePlan(m, `Destroy ${m.handle}`, { confirmText: m.handle });
      plan.lines.push('Soft-deletes the computer and tears down its VM. This cannot be undone from the panel.');
      return plan;
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async () => { await need(deps.lifecycle).destroy(a.machineId); return { resultCode: 'destroyed' }; },
    }),
  },

  'billing.refund': {
    async prepare(a, deps) {
      if (a.amountMinor > deps.refundMaxMinor) throw new FleetAdminError('limit');
      const customer = await deps.db.executor.selectFrom('billing_customers').select('stripe_customer_id')
        .where('clerk_user_id', '=', a.clerkUserId).executeTakeFirst();
      if (!customer) throw new FleetAdminError('not_found');
      const charge = await need(deps.stripe).retrieveCharge(a.chargeId);
      // Only a succeeded, undisputed charge of this user's own customer.
      if (!charge || charge.customerId !== customer.stripe_customer_id) throw new FleetAdminError('not_found');
      if (charge.status !== 'succeeded' || charge.disputed) throw new FleetAdminError('conflict');
      if (a.amountMinor > charge.amountMinor - charge.amountRefundedMinor) throw new FleetAdminError('limit');
      return userPlan(a.clerkUserId, `Refund ${money(a.amountMinor, charge.currency)}`, [
        `Charge ${charge.id.slice(0, 6)}…${charge.id.slice(-4)} of ${money(charge.amountMinor, charge.currency)} paid ${charge.createdAt.slice(0, 10)}`,
        `Already refunded ${money(charge.amountRefundedMinor, charge.currency)}`,
        `Stripe reason: ${a.stripeReason}`,
      ], { amountMinor: a.amountMinor, currency: charge.currency });
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async (record) => {
        const refund = await need(deps.stripe).createRefund({
          chargeId: a.chargeId, amountMinor: a.amountMinor, reason: a.stripeReason,
          actionId: record.actionId, idempotencyKey: `matrix-fleet-refund:${record.actionId}`,
        });
        return refundOutcome(refund);
      },
    }),
    async recover(a, record, deps) {
      const refund = await need(deps.stripe).findRefund(a.chargeId, record.actionId);
      return refund ? refundOutcome(refund) : null;
    },
  },

  'billing.add_month': {
    async prepare(a, deps) {
      const now = deps.now();
      const entitlement = await deps.db.executor.selectFrom('billing_entitlements').selectAll()
        .where('clerk_user_id', '=', a.clerkUserId).executeTakeFirst();
      // Decision Q2: never for free owners.
      if (!entitlement || entitlement.source === 'free') throw new FleetAdminError('conflict');
      const subscription = await deps.db.executor.selectFrom('billing_subscriptions').selectAll()
        .where('clerk_user_id', '=', a.clerkUserId)
        .where('status', 'in', ['active', 'trialing', 'past_due'])
        .orderBy('latest_event_created_at', 'desc').executeTakeFirst();
      if (a.mode === 'stripe_credit') {
        if (!subscription || subscription.price_unit_amount_minor === null || !subscription.price_currency) {
          throw new FleetAdminError('conflict');
        }
        if (await recentCredit(deps.db, a.clerkUserId, new Date(now.getTime() - STRIPE_CREDIT_COOLDOWN_DAYS * DAY_MS), null)) {
          throw new FleetAdminError('limit');
        }
        // One month of the plan, also for annual or multi-month prices.
        const months = monthsPerPeriod(subscription.billing_interval, subscription.price_interval_count);
        if (months === null) throw new FleetAdminError('conflict');
        const amount = Math.round((subscription.price_unit_amount_minor * (subscription.price_quantity ?? 1)) / months);
        if (amount <= 0) throw new FleetAdminError('conflict');
        return userPlan(a.clerkUserId, `Add a month: credit ${money(amount, subscription.price_currency)}`, [
          `Subscription ${subscription.plan_slug} (${subscription.status})`,
          'Stripe applies the credit to the next invoice; the subscription itself does not change.',
        ], { amountMinor: amount, currency: subscription.price_currency.toLowerCase() });
      }
      // comp_override: only for a lapsed paid owner with no live subscription.
      if (subscription) throw new FleetAdminError('conflict');
      return userPlan(a.clerkUserId, `Add a month: ${COMP_OVERRIDE_DAYS}-day ${entitlement.plan_slug} comp`, [
        `Grants plan ${entitlement.plan_slug} for ${COMP_OVERRIDE_DAYS} days from today or from the current comp's end`,
      ]);
    },
    async guardClaim(a, trx, record, deps) {
      // Two credits prepared together must not both be sent: the cooldown is
      // re-checked under a per-owner lock as the action is claimed.
      await lockAddMonthScope(trx, a.clerkUserId);
      // Lock order, as billing webhooks: the owner's billing lock before any
      // entitlement or runtime action row, so a comp grant (which locks the
      // entitlement, cancels suspensions and queues resumes) cannot deadlock
      // with a webhook. The advisory lock lasts until this transaction ends.
      await withAccountDeletionOwnerLock(trx, a.clerkUserId, async () => undefined);
      if (a.mode === 'comp_override') return (await compBlocked(trx, a.clerkUserId)) ? 'conflict' : null;
      const since = new Date(deps.now().getTime() - STRIPE_CREDIT_COOLDOWN_DAYS * DAY_MS);
      return (await recentCredit(trx, a.clerkUserId, since, record.actionId)) ? 'limit' : null;
    },
    execute: (a, deps) => {
      if (a.mode === 'stripe_credit') {
        return {
          kind: 'external',
          run: async (record) => {
            const customer = await deps.db.executor.selectFrom('billing_customers').select('stripe_customer_id')
              .where('clerk_user_id', '=', a.clerkUserId).executeTakeFirst();
            if (!customer || record.amountMinor === null || !record.currency) throw new FleetAdminError('conflict');
            const credit = await need(deps.stripe).createCredit({
              customerId: customer.stripe_customer_id, amountMinor: record.amountMinor, currency: record.currency,
              actionId: record.actionId, idempotencyKey: `matrix-fleet-credit:${record.actionId}`,
            });
            return { resultCode: 'credited', externalRef: credit.id };
          },
        };
      }
      return {
        kind: 'db',
        run: async (trx, record) => {
          const now = deps.now();
          const entitlement = await trx.executor.selectFrom('billing_entitlements').selectAll()
            .where('clerk_user_id', '=', a.clerkUserId).forUpdate().executeTakeFirst();
          // The owner may have subscribed since prepare: a comp would then override the paid plan.
          if (!entitlement || await compBlocked(trx, a.clerkUserId)) throw new FleetAdminError('conflict');
          const current = await trx.executor.selectFrom('billing_entitlement_overrides').select('expires_at')
            .where('clerk_user_id', '=', a.clerkUserId).where('revoked_at', 'is', null)
            .where('expires_at', '>', now.toISOString()).orderBy('expires_at', 'desc').executeTakeFirst();
          const start = current?.expires_at ? Math.max(Date.parse(current.expires_at), now.getTime()) : now.getTime();
          const expiresAt = new Date(start + COMP_OVERRIDE_DAYS * DAY_MS).toISOString();
          const id = `${FLEET_COMP_ID_PREFIX}${randomUUID()}`;
          await trx.executor.insertInto('billing_entitlement_overrides').values({
            id,
            clerk_user_id: a.clerkUserId,
            plan_slug: entitlement.plan_slug,
            status: 'active',
            max_runtime_slots: entitlement.max_runtime_slots,
            included_runtime_slots: entitlement.included_runtime_slots,
            addon_runtime_slots: entitlement.addon_runtime_slots,
            default_server_type: entitlement.default_server_type,
            allowed_server_types: entitlement.allowed_server_types,
            reason: `fleet admin ${record.actionId}`,
            created_by: record.actorClerkUserId,
            expires_at: expiresAt,
            revoked_at: null,
            created_at: now.toISOString(),
          }).execute();
          // Access restored on paper must also restore the computer: queue the
          // owner's billing-suspended paid runtimes for resume through the
          // existing billing lifecycle, in the same transaction as the comp.
          // A suspension already queued or running for the lapsed plan would
          // turn the computer off during the comp: cancel it first.
          await cancelOwnerSuspensions(trx, a.clerkUserId, now);
          const resumes = await queueCompResumes(trx, a.clerkUserId, entitlement.stripe_subscription_id, now);
          return { resultCode: resumes > 0 ? 'comp_granted_resume_queued' : 'comp_granted', externalRef: id };
        },
      };
    },
    async recover(a, record, deps) {
      if (a.mode !== 'stripe_credit') return null;
      const customer = await deps.db.executor.selectFrom('billing_customers').select('stripe_customer_id')
        .where('clerk_user_id', '=', a.clerkUserId).executeTakeFirst();
      if (!customer) return null;
      const credit = await need(deps.stripe).findCredit(customer.stripe_customer_id, record.actionId, record.createdAt);
      return credit ? { resultCode: 'credited', externalRef: credit.id } : null;
    },
  },

  'user.ban': {
    async prepare(a, deps) {
      const handle = await primaryHandle(deps.db, a.clerkUserId);
      return userPlan(a.clerkUserId, `Ban ${handle}`, ['Signs the user out and blocks sign-in until unbanned.'], { confirmText: handle });
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async () => { await need(deps.clerk).setBanned(a.clerkUserId, true); return { resultCode: 'banned' }; },
    }),
    guardClaim: (a, trx, record) => banClaimGuard(a.clerkUserId, trx, record),
    recoverRepeatsCall: true,
    async recover(a, record, deps) {
      // A newer ban or unban decision wins; the old one is never replayed over it.
      if (await newerBanDecision(deps.db, a.clerkUserId, record)) return { resultCode: 'superseded' };
      await need(deps.clerk).setBanned(a.clerkUserId, true);
      return { resultCode: 'banned' };
    },
  },
  'user.unban': {
    async prepare(a, deps) {
      const handle = await primaryHandle(deps.db, a.clerkUserId);
      return userPlan(a.clerkUserId, `Unban ${handle}`, ['Allows the user to sign in again.'], { confirmText: handle });
    },
    execute: (a, deps) => ({
      kind: 'external',
      run: async () => { await need(deps.clerk).setBanned(a.clerkUserId, false); return { resultCode: 'unbanned' }; },
    }),
    guardClaim: (a, trx, record) => banClaimGuard(a.clerkUserId, trx, record),
    recoverRepeatsCall: true,
    async recover(a, record, deps) {
      // A newer ban or unban decision wins; the old one is never replayed over it.
      if (await newerBanDecision(deps.db, a.clerkUserId, record)) return { resultCode: 'superseded' };
      await need(deps.clerk).setBanned(a.clerkUserId, false);
      return { resultCode: 'unbanned' };
    },
  },

  'free.invite_add': {
    async prepare(a) {
      return userPlan(a.clerkUserId, 'Invite to the free plan', [`User ${a.clerkUserId}`]);
    },
    execute: (a) => ({
      kind: 'db',
      run: async (trx, record) => {
        const inserted = await trx.executor.insertInto('free_tier_invites')
          .values({ clerk_user_id: a.clerkUserId, invited_by: record.actorClerkUserId })
          .onConflict((oc) => oc.column('clerk_user_id').doNothing()).returning('clerk_user_id').executeTakeFirst();
        return { resultCode: inserted ? 'invited' : 'already_invited' };
      },
    }),
  },
  'free.invite_remove': {
    async prepare(a) {
      return userPlan(a.clerkUserId, 'Remove a free plan invite', [`User ${a.clerkUserId}`]);
    },
    execute: (a) => ({
      kind: 'db',
      run: async (trx) => {
        // A consumed invite is the record of a runtime that exists; it stays.
        const removed = await trx.executor.deleteFrom('free_tier_invites')
          .where('clerk_user_id', '=', a.clerkUserId).where('consumed_at', 'is', null)
          .returning('clerk_user_id').executeTakeFirst();
        if (!removed) throw new FleetAdminError('conflict');
        return { resultCode: 'removed' };
      },
    }),
  },

  'staff.grant': {
    async prepare(a, deps) {
      if (!(await deps.isStaffCandidate(a.clerkUserId))) throw new FleetAdminError('conflict');
      return { ...userPlan(a.clerkUserId, `Grant fleet role ${a.role}`, [`User ${a.clerkUserId}`]), targetKind: 'grant' };
    },
    execute: (a, deps) => ({
      kind: 'db',
      run: async (trx, record) => {
        if (!(await deps.isStaffCandidate(a.clerkUserId))) throw new FleetAdminError('conflict');
        await lockOwners(trx);
        const now = deps.now();
        const current = await trx.executor.selectFrom('fleet_admin_grants').select('role')
          .where('clerk_user_id', '=', a.clerkUserId).where('revoked_at', 'is', null).executeTakeFirst();
        if (current?.role === 'owner' && a.role !== 'owner' && (await activeOwners(trx)) <= 1) throw new FleetAdminError('conflict');
        await trx.executor.insertInto('fleet_admin_grants').values({
          clerk_user_id: a.clerkUserId, role: a.role, granted_by: record.actorClerkUserId, granted_at: now, revoked_at: null, revoked_by: null,
        }).onConflict((oc) => oc.column('clerk_user_id').doUpdateSet({
          role: a.role, granted_by: record.actorClerkUserId, granted_at: now, revoked_at: null, revoked_by: null,
        })).execute();
        return { resultCode: 'granted' };
      },
    }),
  },
  'staff.revoke': {
    async prepare(a, deps) {
      const grant = await deps.db.executor.selectFrom('fleet_admin_grants').select('role')
        .where('clerk_user_id', '=', a.clerkUserId).where('revoked_at', 'is', null).executeTakeFirst();
      if (!grant) throw new FleetAdminError('not_found');
      return { ...userPlan(a.clerkUserId, `Revoke fleet role ${grant.role}`, [`User ${a.clerkUserId}`]), targetKind: 'grant' };
    },
    execute: (a, deps) => ({
      kind: 'db',
      run: async (trx, record) => {
        await lockOwners(trx);
        const grant = await trx.executor.selectFrom('fleet_admin_grants').select('role')
          .where('clerk_user_id', '=', a.clerkUserId).where('revoked_at', 'is', null).executeTakeFirst();
        if (!grant) throw new FleetAdminError('not_found');
        // The last owner cannot be removed: the panel would have no one to grant or approve.
        if (grant.role === 'owner' && (await activeOwners(trx)) <= 1) throw new FleetAdminError('conflict');
        await trx.executor.updateTable('fleet_admin_grants')
          .set({ revoked_at: deps.now(), revoked_by: record.actorClerkUserId })
          .where('clerk_user_id', '=', a.clerkUserId).where('revoked_at', 'is', null).execute();
        return { resultCode: 'revoked' };
      },
    }),
  },

  'app.approve_build': {
    async prepare(a, deps) {
      const owner = await deps.db.executor.selectFrom('fleet_admin_grants').select('role')
        .where('clerk_user_id', '=', a.ownerClerkUserId).where('revoked_at', 'is', null).executeTakeFirst();
      if (owner?.role !== 'owner') throw new FleetAdminError('conflict');
      return {
        targetKind: 'app_build', targetId: `${a.appId}:${a.buildId}`, targetOwnerClerkUserId: a.ownerClerkUserId,
        title: `Approve ${a.appId} build ${a.buildId.slice(0, 12)}`,
        lines: [`Owner ${a.ownerClerkUserId}`, 'Replaces the currently approved build of this app.'],
        confirmText: null, amountMinor: null, currency: null,
      };
    },
    execute: (a, deps) => ({
      kind: 'db',
      run: async (trx, record) => {
        const now = deps.now();
        // Concurrent approvals for one app serialize here, so the one-live-build index never sees two.
        await lockClaimScope(trx, `fleet-app-build:${a.ownerClerkUserId}:${a.appId}`);
        await trx.executor.updateTable('fleet_admin_app_builds').set({ revoked_at: now, revoked_by: record.actorClerkUserId })
          .where('owner_clerk_user_id', '=', a.ownerClerkUserId).where('app_id', '=', a.appId).where('revoked_at', 'is', null)
          .where('build_id', '!=', a.buildId).execute();
        await trx.executor.insertInto('fleet_admin_app_builds').values({
          owner_clerk_user_id: a.ownerClerkUserId, app_id: a.appId, build_id: a.buildId,
          approved_by: record.actorClerkUserId, approved_at: now, revoked_at: null, revoked_by: null,
        }).onConflict((oc) => oc.columns(['owner_clerk_user_id', 'app_id', 'build_id']).doUpdateSet({
          approved_by: record.actorClerkUserId, approved_at: now, revoked_at: null, revoked_by: null,
        })).execute();
        return { resultCode: 'approved' };
      },
    }),
  },
  'app.revoke_build': {
    async prepare(a) {
      return {
        targetKind: 'app_build', targetId: `${a.appId}:${a.buildId}`, targetOwnerClerkUserId: a.ownerClerkUserId,
        title: `Revoke ${a.appId} build ${a.buildId.slice(0, 12)}`, lines: ['Staff can no longer use this build.'],
        confirmText: null, amountMinor: null, currency: null,
      };
    },
    execute: (a, deps) => ({
      kind: 'db',
      run: async (trx, record) => {
        const revoked = await trx.executor.updateTable('fleet_admin_app_builds')
          .set({ revoked_at: deps.now(), revoked_by: record.actorClerkUserId })
          .where('owner_clerk_user_id', '=', a.ownerClerkUserId).where('app_id', '=', a.appId)
          .where('build_id', '=', a.buildId).where('revoked_at', 'is', null).returning('build_id').executeTakeFirst();
        if (!revoked) throw new FleetAdminError('not_found');
        return { resultCode: 'revoked' };
      },
    }),
  },
};

/**
 * Ban and unban for one user run one at a time: while an earlier decision is
 * still executing (its outcome possibly unknown), a new one is refused, so
 * recovery can never replay an old decision over a newer one.
 */
async function banClaimGuard(clerkUserId: string, trx: PlatformDB, record: FleetActionRecord): Promise<FleetAdminError['code'] | null> {
  await lockClaimScope(trx, `fleet-ban:${clerkUserId}`);
  const open = await trx.executor.selectFrom('fleet_admin_actions').select('action_id')
    .where('type', 'in', ['user.ban', 'user.unban']).where('target_id', '=', clerkUserId)
    .where('status', '=', 'executing').where('action_id', '!=', record.actionId).executeTakeFirst();
  return open ? 'conflict' : null;
}

async function newerBanDecision(db: PlatformDB, clerkUserId: string, record: FleetActionRecord): Promise<boolean> {
  const newer = await db.executor.selectFrom('fleet_admin_actions').select('action_id')
    .where('type', 'in', ['user.ban', 'user.unban']).where('target_id', '=', clerkUserId)
    .where('status', 'in', ['executing', 'succeeded']).where('action_id', '!=', record.actionId)
    .where('created_at', '>', record.createdAt).executeTakeFirst();
  return Boolean(newer);
}

/**
 * Queues a billing `resume` for each of the owner's suspended paid runtimes.
 * Free metal runtimes are never touched (they sleep and wake on their own).
 * Returns how many were queued.
 */
async function queueCompResumes(trx: PlatformDB, clerkUserId: string, fallbackSubscriptionId: string | null, now: Date): Promise<number> {
  // Suspended or suspending runtimes resume now. A runtime whose suspension is
  // already in flight may still be powered off after the cancel request lands
  // (past the dispatcher's last check), so it also gets a resume, timed after
  // that suspension's lease can have ended; resuming a running VPS is a no-op.
  const machines = await trx.executor.selectFrom('user_machines as m')
    .select(['m.runtime_slot', sql<boolean>`m.status NOT IN ('suspended', 'suspending')`.as('in_flight_only')])
    .where('m.clerk_user_id', '=', clerkUserId).where('m.provisioning_class', '=', 'customer')
    .where('m.deleted_at', 'is', null).where('m.substrate', '!=', 'metal')
    .where((eb) => eb.or([
      eb('m.status', 'in', ['suspended', 'suspending']),
      eb.exists(eb.selectFrom('billing_runtime_actions as a').select(sql<number>`1`.as('one'))
        .whereRef('a.machine_id', '=', 'm.machine_id').where('a.action', '=', 'suspend').where('a.status', '=', 'running')),
    ]))
    .execute();
  let queued = 0;
  for (const machine of machines) {
    const subscription = await trx.executor.selectFrom('billing_subscriptions').select('stripe_subscription_id')
      .where('clerk_user_id', '=', clerkUserId).where('runtime_slot', '=', machine.runtime_slot)
      .orderBy('latest_event_created_at', 'desc').executeTakeFirst();
    const subscriptionId = subscription?.stripe_subscription_id ?? fallbackSubscriptionId;
    if (!subscriptionId) continue;
    const executeAfter = machine.in_flight_only ? new Date(now.getTime() + IN_FLIGHT_SUSPEND_SETTLE_MS) : now;
    const action = await enqueueBillingRuntimeAction(trx, {
      clerkUserId, runtimeSlot: machine.runtime_slot, stripeSubscriptionId: subscriptionId,
      action: 'resume', reason: 'billing_recovered', executeAfter: executeAfter.toISOString(), createdAt: now.toISOString(),
    });
    if (action) queued += 1;
  }
  return queued;
}

/** Long enough for an in-flight billing suspension to finish or stop before the compensating resume runs. */
const IN_FLIGHT_SUSPEND_SETTLE_MS = 5 * 60_000;

/**
 * Cancels every queued billing suspension of the owner's runtimes and asks a
 * running one to stop (the dispatcher checks `cancel_requested_at` between
 * steps). A suspension that still completes is undone by the queued resume.
 */
async function cancelOwnerSuspensions(trx: PlatformDB, clerkUserId: string, now: Date): Promise<void> {
  const subscriptions = await trx.executor.selectFrom('billing_runtime_actions as a')
    .innerJoin('user_machines as m', 'm.machine_id', 'a.machine_id')
    .select('a.stripe_subscription_id').distinct()
    .where('m.clerk_user_id', '=', clerkUserId).where('a.action', '=', 'suspend')
    .where('a.status', 'in', ['queued', 'running']).execute();
  for (const row of subscriptions) {
    await cancelOutstandingBillingRuntimeActions(trx, row.stripe_subscription_id, 'suspend', now.toISOString());
  }
}

const OWNER_CHANGE_LOCK = 623_003;
async function lockOwners(trx: PlatformDB): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(${OWNER_CHANGE_LOCK})`.execute(trx.executor);
}
async function activeOwners(trx: PlatformDB): Promise<number> {
  const row = await trx.executor.selectFrom('fleet_admin_grants').select((eb) => eb.fn.countAll<string>().as('n'))
    .where('role', '=', 'owner').where('revoked_at', 'is', null).executeTakeFirst();
  return Number(row?.n ?? 0);
}

export function fleetActionHandler(type: FleetActionType): FleetActionHandler {
  return FLEET_ACTION_HANDLERS[type] as FleetActionHandler;
}
