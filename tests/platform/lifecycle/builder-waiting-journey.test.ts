import { describe, expect, it } from 'vitest';
import type { BillingEntitlement } from '../../../packages/platform/src/billing.js';
import type { UserMachineRecord } from '../../../packages/platform/src/db.js';
import { deriveJourneyPhase } from '../../../packages/platform/src/journey.js';
import { BUILDER_WAITING_FAILURE_CODE } from '../../../packages/platform/src/substrates/metal-build-contract.js';

/**
 * A paid Studio v2 Builder waiting for metal capacity (spec 2792 LC-3,
 * ENG-771). User outcome: an owner whose room went after paying sees
 * "Available soon, you're in line" and waits; the platform builds it. Faults
 * detected: the place in line shown as a failed build with a Retry button, and
 * an owner who stopped paying kept in the waiting state.
 */

const AT = new Date('2026-12-08T12:00:00.000Z');

describe('journey: a paid Builder in line', () => {
  const entitlement: BillingEntitlement = {
    clerkUserId: 'user_buyer', source: 'stripe', planSlug: 'matrix_builder', status: 'active',
    maxRuntimeSlots: 1, includedRuntimeSlots: 1, addonRuntimeSlots: 0,
    defaultServerType: 'metal', allowedServerTypes: ['metal'],
    stripeSubscriptionId: 'sub_1', stripePriceId: 'price_builder_monthly', gracePeriodEndsAt: null,
    effectiveFrom: '2026-12-08T11:00:00.000Z', effectiveUntil: null, updatedAt: '2026-12-08T11:00:00.000Z',
  };
  const waiting = {
    machineId: 'm-wait', clerkUserId: 'user_buyer', handle: 'bea', runtimeSlot: 'primary', provisioningClass: 'customer',
    developerTools: ['codex', 'claude-code'], hetznerServerId: null, publicIPv4: null, publicIPv6: null,
    status: 'failed', substrate: 'vps', imageVersion: null, serverType: null, registrationTokenHash: null,
    registrationTokenExpiresAt: null, provisionedAt: '2026-12-08T11:30:00.000Z', lastSeenAt: null, deletedAt: null,
    failureCode: BUILDER_WAITING_FAILURE_CODE, failureAt: '2026-12-08T11:30:00.000Z', attempt: 0,
    recoveryOldServerId: null, metalHostId: null, metalVmId: null,
  } as unknown as UserMachineRecord;

  const derive = (liveMachine: UserMachineRecord, entitled: BillingEntitlement | null = entitlement) => deriveJourneyPhase({
    entitlement: entitled, checkoutAttempt: null, liveMachine, prebillingIntent: null, firstRun: null, now: AT,
    settlingWindowMs: 600_000, maxProvisionAttempts: 3, appOrigin: 'https://app.matrix-os.com',
  });

  it('says available soon and waits, instead of a failure with Retry', () => {
    expect(derive(waiting)).toEqual({
      phase: 'provisioning',
      detail: "Available soon, you're in line.",
      nextAction: { kind: 'wait' },
      waiting: { reason: 'capacity', since: '2026-12-08T11:30:00.000Z' },
    });
  });

  it('keeps an ordinary failed build on the failure and Retry state', () => {
    expect(derive({ ...waiting, failureCode: 'provider_unavailable', attempt: 1 })).toMatchObject({
      phase: 'provisioning_failed', nextAction: { kind: 'retry_provision' },
    });
  });

  it('sends an owner who stopped paying back to plans', () => {
    expect(derive(waiting, { ...entitlement, status: 'canceled' })).toMatchObject({ phase: 'plan_required' });
  });
});
