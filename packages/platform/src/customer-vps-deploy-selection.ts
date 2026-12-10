import { isPreviewPairBundle } from "@matrix-os/contracts/preview-pair";
import { CustomerVpsError } from "./customer-vps-errors.js";
import type { UserMachineRecord } from './db.js';
import type { DeployTarget } from './customer-vps.js';

export function selectCustomerVpsDeployMachines<
  T extends Pick<UserMachineRecord, 'handle' | 'provisioningClass'> & { substrate?: UserMachineRecord['substrate'] },
>(
  runningMachines: readonly T[],
  target?: DeployTarget,
): T[] {
  if (target?.version && isPreviewPairBundle(target.version)) {
    throw new CustomerVpsError(409, 'invalid_state', 'Update unavailable');
  }
  // A Private Preview changes code only through its owner's explicit update (spec 537).
  // A metal VM installs only the bundle it was created with, except a preview
  // an operator targets by handle (spec 2712).
  if (target?.handle) {
    return runningMachines.filter((machine) => machine.handle === target.handle
      && machine.provisioningClass !== 'private-preview'
      && (machine.substrate !== 'metal' || machine.provisioningClass === 'preview'));
  }
  // Previews run pinned PR bundles; only an explicit handle target updates them.
  return runningMachines.filter((machine) => machine.provisioningClass === 'customer'
    && machine.substrate !== 'metal');
}
