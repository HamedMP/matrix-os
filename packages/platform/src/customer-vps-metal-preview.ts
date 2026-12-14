import { getUserMachine, type PlatformDB } from './db.js';
import { CustomerVpsError } from './customer-vps-errors.js';
import { getActivePreviewMachineByHandle } from './customer-vps-preview.js';
import { activeProvisionResponse } from './customer-vps-support.js';
import type { PreviewProvisionRequest } from './customer-vps-schema.js';
import type { MetalPreviewProvisioner, PreviewProvisionResponse } from './customer-vps-types.js';

/**
 * `preview-vps` previews on metal (spec 2712, ENG-629). A preview keeps the
 * substrate it was created on: only a slot with no preview, or with a metal
 * one, goes to metal. Refusals carry codes the workflow can act on; only
 * `metal_capacity` and `metal_unavailable` make it fall back to Hetzner.
 */

export type PreviewSubstrate = PreviewProvisionResponse['substrate'];

/** The substrate of the preview already holding this handle, if any (any status). */
export async function existingPreviewSubstrate(db: PlatformDB, handle: string): Promise<PreviewSubstrate | null> {
  const existing = await getActivePreviewMachineByHandle(db, handle);
  if (!existing) return null;
  return existing.substrate === 'metal' ? 'metal' : 'hetzner';
}

export async function provisionMetalPreview(input: {
  db: PlatformDB;
  metal: MetalPreviewProvisioner | undefined;
  request: PreviewProvisionRequest;
  ownerPreviewLimit: number;
  etaSeconds: number;
}): Promise<PreviewProvisionResponse> {
  const { db, metal, request } = input;
  if (!metal) throw new CustomerVpsError(503, 'metal_unavailable', 'Metal previews unavailable');
  const result = await metal.provisionPreview({
    clerkUserId: request.clerkUserId,
    handle: request.handle,
    accessClerkUserIds: request.accessClerkUserIds,
    ownerPreviewLimit: input.ownerPreviewLimit,
  });
  if ('error' in result) {
    switch (result.error) {
      case 'busy':
        throw new CustomerVpsError(503, 'metal_capacity', 'Metal preview capacity unavailable');
      case 'owner_limit':
        throw new CustomerVpsError(429, 'quota_exceeded', 'Preview capacity unavailable');
      case 'free_owner':
        throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
      default:
        throw new CustomerVpsError(503, 'metal_unavailable', 'Metal previews unavailable');
    }
  }
  const row = await getUserMachine(db, result.machineId);
  if (!row || row.deletedAt) throw new CustomerVpsError(503, 'metal_unavailable', 'Metal previews unavailable');
  return { ...activeProvisionResponse(row, input.etaSeconds), substrate: 'metal' };
}
