import { errorCodeOf, errorNameOf, logEvent } from './structured-log.js';

export type CustomerVpsFailureCode =
  | 'quota_exceeded'
  | 'snapshot_quota_exceeded'
  | 'provider_unavailable'
  | 'provider_timeout'
  | 'snapshot_clone_rejected'
  | 'user_data_too_large'
  | 'r2_unavailable'
  | 'invalid_state'
  | 'already_registered'
  | 'billing_required'
  | 'region_required'
  | 'not_found'
  | 'registration_rejected'
  | 'registration_timeout'
  | 'retry_exhausted'
  /** Journey only: a free build start inside the per-owner throttle window. */
  | 'retry_throttled'
  /** Journey only: a failed computer that once ran; a rebuild would retire it. */
  | 'support_required'
  /** Journey only: the free plan has no room for another computer. */
  | 'free_capacity_full'
  /** Spec 2712: no metal host has room for a preview (the workflow falls back to Hetzner). */
  | 'metal_capacity'
  /** Spec 2712: metal is not configured or not reachable for a preview. */
  | 'metal_unavailable'
  | 'unknown';

export class CustomerVpsError extends Error {
  readonly status: number;
  readonly code: CustomerVpsFailureCode;
  readonly publicMessage: string;

  constructor(status: number, code: CustomerVpsFailureCode, publicMessage: string) {
    super(publicMessage);
    this.status = status;
    this.code = code;
    this.publicMessage = publicMessage;
  }
}

export type PreviewSnapshotUnavailableReason =
  | 'bundle_resolution_failed'
  | 'bundle_url_unpinnable'
  | 'existing_machine_snapshot_mismatch'
  | 'snapshot_binding_failed'
  | 'persisted_snapshot_missing'
  | 'persisted_provider_image_missing'
  | 'persisted_provider_image_unavailable'
  | 'persisted_snapshot_not_ready'
  | 'persisted_snapshot_ready_at_missing'
  | 'persisted_snapshot_stale'
  | 'persisted_bundle_version_mismatch'
  | 'persisted_bundle_digest_mismatch'
  | 'pre_create_snapshot_changed'
  | 'create_intent_unavailable'
  | 'create_intent_denied'
  | 'provider_create_action_rejected';

/**
 * Carries a bounded, non-secret diagnostic for server-side logging while the
 * public error contract stays deliberately generic.
 */
export class PreviewSnapshotUnavailableError extends CustomerVpsError {
  readonly internalReason: PreviewSnapshotUnavailableReason;

  constructor(internalReason: PreviewSnapshotUnavailableReason) {
    super(409, 'snapshot_clone_rejected', 'Provisioning image unavailable');
    this.name = 'PreviewSnapshotUnavailableError';
    this.internalReason = internalReason;
  }
}

/**
 * The provider returned a bounded HTTP rejection, proving that create did not
 * have an ambiguous transport outcome. Callers may retry or fail without an
 * orphan-discovery delay; the raw provider response remains server-side only.
 */
export class DefinitiveProviderRejectionError extends CustomerVpsError {
  constructor(
    status: number,
    code: CustomerVpsFailureCode,
    publicMessage: string,
  ) {
    super(status, code, publicMessage);
    this.name = 'DefinitiveProviderRejectionError';
  }
}

export function genericProviderError(err: unknown): CustomerVpsError {
  if (err instanceof CustomerVpsError) return err;
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return new CustomerVpsError(500, 'provider_timeout', 'Provisioning provider unavailable');
  }
  return new CustomerVpsError(500, 'provider_unavailable', 'Provisioning provider unavailable');
}

export interface CustomerVpsLogOwner {
  clerkUserId?: string;
  handle?: string;
  machineId?: string;
}

/**
 * Logs a customer VPS failure twice: a structured line attributed to the
 * owner (name, enumerated code and bounded reason only), and the raw provider
 * text as a plain unattributed line that the Guardian sink never forwards.
 */
/** Projects a machine row to the owner fields used for log attribution. */
export function customerVpsLogOwner(row: { clerkUserId: string; handle: string; machineId: string }): CustomerVpsLogOwner {
  return { clerkUserId: row.clerkUserId, handle: row.handle, machineId: row.machineId };
}

/**
 * ERROR for terminal failures. INFO for expected, self-healing outcomes
 * (ambiguous creates awaiting reconciliation, interrupted passes, cleanups
 * queued for retry): the Guardian sink forwards WARNING and above, so those
 * must not page anyone.
 */
export type CustomerVpsLogSeverity = 'INFO' | 'ERROR';

export function logCustomerVpsError(
  context: string,
  err: unknown,
  owner: CustomerVpsLogOwner = {},
  severity: CustomerVpsLogSeverity = 'ERROR',
): void {
  const message = err instanceof Error ? err.message : String(err);
  const internalReason = err instanceof PreviewSnapshotUnavailableError
    ? ` internalReason=${err.internalReason}`
    : '';
  logEvent(severity, 'customer_vps.error', {
    context,
    clerkUserId: owner.clerkUserId,
    handle: owner.handle,
    machineId: owner.machineId,
    errorName: errorNameOf(err),
    errorCode: errorCodeOf(err),
    internalReason: err instanceof PreviewSnapshotUnavailableError ? err.internalReason : undefined,
  });
  console.error(`[customer-vps] ${context}: ${message}${internalReason}`);
}
