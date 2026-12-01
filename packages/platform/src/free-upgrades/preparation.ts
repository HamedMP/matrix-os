import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { CustomerVpsService } from '../customer-vps.js';
import { HetznerLocationSchema, HetznerServerTypeSchema } from '../customer-vps-schema.js';
import { getUserMachine, type PlatformDB } from '../db.js';
import type { PrebillingProvisioningConfig } from '../prebilling-provisioning-config.js';
import { prebillingRolloutIncludesUser } from '../prebilling-provisioning-config.js';
import { admitPrebillingIntent, createPrebillingIntent, markPrebillingPreparationFailed } from '../prebilling-provisioning-store.js';
import type { FreeUpgradePrebilling } from './checkout.js';
import { FREE_UPGRADE_TARGET_SLOT } from './slots.js';

export function createFreeUpgradePreparation(options: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  config: PrebillingProvisioningConfig;
  provisioner: Pick<CustomerVpsService, 'provisionForCheckout'>;
}) {
  const { db, env, config, provisioner } = options;
  async function prepare(input: Parameters<FreeUpgradePrebilling['startPreparation']>[0], paid: boolean) {
    const now = new Date().toISOString();
    if (!paid && (!prebillingRolloutIncludesUser(config, input.owner) || input.sessionExpiresAt <= now)) return false;
    const selection = await withAccountDeletionOwnerLock(db, input.owner, async (trx, admission) => {
      if (!admission.newWorkAllowed) return null;
      const upgrade = await trx.executor.selectFrom('free_upgrades')
        .selectAll().where('id', '=', input.upgradeId).where('clerk_user_id', '=', input.owner)
        .where('state', 'in', paid ? ['paid', 'target_building'] : ['checkout_pending']).executeTakeFirst();
      if (!upgrade || upgrade.quote.serverType !== input.serverType || upgrade.quote.regionSlug !== input.regionSlug) return null;
      const source = await getUserMachine(trx, upgrade.source_machine_id);
      if (!source || source.deletedAt || source.generation !== upgrade.source_generation) return null;
      // Reinstall every recorded tool during a move. The reduced Starter
      // selector limits signup defaults, not the owner's installed tool set.
      const selectedTools = source.developerTools;
      const result = await createPrebillingIntent(trx, {
        id: upgrade.id, checkoutAttemptId: upgrade.id, clerkUserId: input.owner,
        runtimeSlot: FREE_UPGRADE_TARGET_SLOT, planSlug: upgrade.quote.planSlug, billingInterval: 'monthly',
        serverType: input.serverType, regionSlug: input.regionSlug, developerTools: selectedTools, createdAt: now,
      });
      if (!result.selectionMatches || result.intent.checkoutAttemptId !== upgrade.id) return null;
      if (paid && result.intent.state === 'cleaned') {
        await trx.executor.updateTable('prebilling_provisioning_intents').set((eb) => ({
          state: 'payment_settling', cleaned_at: null, cleanup_lease_expires_at: null,
          cleanup_claimed_at: null, revision: eb('revision', '+', 1), updated_at: now,
        })).where('id', '=', upgrade.id).where('state', '=', 'cleaned').where('machine_id', 'is', null).execute();
      }
      if (paid) {
        await trx.executor.updateTable('prebilling_provisioning_intents').set({
          payment_confirmed_at: upgrade.paid_at,
          stripe_session_id: input.sessionId, stripe_session_expires_at: input.sessionExpiresAt,
        }).where('id', '=', upgrade.id).where('runtime_slot', '=', FREE_UPGRADE_TARGET_SLOT)
          .where('payment_confirmed_at', 'is', null).execute();
      }
      return { source, tools: selectedTools, upgradeId: upgrade.id };
    }, env);
    if (!selection) return false;
    const admission = await admitPrebillingIntent(db, {
      intentId: selection.upgradeId, stripeSessionId: input.sessionId,
      stripeSessionExpiresAt: input.sessionExpiresAt, maxActive: config.maxActive, now,
    });
    if (!admission.admitted) return admission.intent.state === 'ready_waiting_for_billing';
    try {
      await provisioner.provisionForCheckout({
        clerkUserId: input.owner, handle: selection.source.handle, runtimeSlot: FREE_UPGRADE_TARGET_SLOT,
        serverType: HetznerServerTypeSchema.parse(input.serverType),
        location: HetznerLocationSchema.parse(input.regionSlug.slice('region_'.length)),
        developerTools: selection.tools,
      }, selection.upgradeId, { dispatch: 'detached' });
      return true;
    } catch (error: unknown) {
      await markPrebillingPreparationFailed(db, {
        intentId: selection.upgradeId, now, errorCode: error instanceof Error ? error.name : 'preparation_failed',
      });
      throw error;
    }
  }
  return {
    startPreparation: (input: Parameters<FreeUpgradePrebilling['startPreparation']>[0]) => prepare(input, false),
    preparePaid: (input: Parameters<FreeUpgradePrebilling['startPreparation']>[0]) => prepare(input, true),
  };
}
