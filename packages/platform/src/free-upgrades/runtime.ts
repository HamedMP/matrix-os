import type { CustomerVpsService } from '../customer-vps.js';
import type { PlatformDB } from '../db.js';
import { isFreeUpgradeEnabled, type ServerFeatureFlags } from '../feature-flags/server-flags.js';
import { loadPrebillingProvisioningConfig } from '../prebilling-provisioning-config.js';
import type { FreeUpgradePrebilling } from './checkout.js';
import { createFreeUpgradePreparation } from './preparation.js';
import { startFreeUpgradeRunner, type UpgradeGuestTransfer } from './runner.js';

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
  backgroundWorkersEnabled: boolean;
}): FreeUpgradeRuntime | undefined {
  if (!input.provisioner || !input.transfer) return undefined;
  const { db, env, flags, provisioner, transfer } = input;
  const preparation = createFreeUpgradePreparation({
    db, env, config: loadPrebillingProvisioningConfig(env), provisioner,
  });
  const stop = input.backgroundWorkersEnabled ? startFreeUpgradeRunner({ db, env, transfer, preparation }) : undefined;
  return {
    admission: (owner) => isFreeUpgradeEnabled(flags, owner),
    preparation: { ...preparation, canStart: transfer.canStart },
    shutdown: async () => { await stop?.(); },
  };
}
