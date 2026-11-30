import { z } from 'zod/v4';
import type { StripeBillingClient } from '../billing/stripe-client.js';
import type { CustomerVpsService } from '../customer-vps.js';
import type { PlatformDB } from '../db.js';
import { isFreeUpgradeEnabled, type ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { loadPrebillingProvisioningConfig } from '../prebilling-provisioning-config.js';
import type { FreeUpgradePrebilling } from './checkout.js';
import { reconcileExpiredFreeUpgradeCheckouts } from './payment-webhook.js';
import { createFreeUpgradePreparation } from './preparation.js';
import { startFreeUpgradeRunner, type UpgradeGuestTransfer } from './runner.js';

const MoveLimit = z.coerce.number().int().min(1).max(100);

export interface FreeUpgradeRuntime {
  admission(owner: string): Promise<boolean>;
  preparation: FreeUpgradePrebilling;
  shutdown(): Promise<void>;
}

export function createFreeUpgradeRuntime(input: {
  db: PlatformDB;
  env: NodeJS.ProcessEnv;
  flags: ServerFeatureFlags;
  provisioner?: Pick<CustomerVpsService, 'provisionForCheckout'>;
  transfer?: UpgradeGuestTransfer;
  retrieveCheckoutSession?: StripeBillingClient['retrieveCheckoutSession'];
  backgroundWorkersEnabled: boolean;
}): FreeUpgradeRuntime | undefined {
  if (!input.provisioner || !input.transfer) return undefined;
  const { db, env, flags, provisioner, transfer } = input;
  const preparation = createFreeUpgradePreparation({
    db, env, config: loadPrebillingProvisioningConfig(env), provisioner,
  });
  const retrieve = input.retrieveCheckoutSession;
  const stop = input.backgroundWorkersEnabled ? startFreeUpgradeRunner({ db, env, transfer, preparation,
    fleetLimit: MoveLimit.safeParse(env.FREE_UPGRADE_MAX_CONCURRENT_MOVES).data,
    hostLimit: MoveLimit.safeParse(env.FREE_UPGRADE_MAX_MOVES_PER_HOST).data,
    ...(retrieve ? { reconcileExpiredCheckouts: (now: Date) => reconcileExpiredFreeUpgradeCheckouts(db, env, retrieve, now) } : {}),
  }) : undefined;
  return {
    admission: (owner) => isFreeUpgradeEnabled(flags, owner),
    preparation: { ...preparation, canStart: transfer.canStart },
    shutdown: async () => { await stop?.(); },
  };
}
