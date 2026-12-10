import { isPreviewPairBundle } from "@matrix-os/contracts/preview-pair";
import { withAccountDeletionAdmission } from './account-deletion/admission.js';
/** Customer VPS provisioning requests, split from customer-vps.ts. */
import type { PlatformDB, UserMachineProvisioningClass, UserMachineRecord } from './db.js';
import {
  getActiveUserMachineByClerkId,
  getUserMachine,
  insertUserMachine,
  listActiveUserMachinesByClerkId,
  listNonDeletedUserMachinesByClerkId,
  lockUserMachineProvisioning,
  retireUserMachine,
  runInPlatformTransaction,
  updateUserMachine,
} from './db.js';
import {
  CustomerVpsError,
  PreviewSnapshotUnavailableError,
  logCustomerVpsError,
} from './customer-vps-errors.js';
import { type PreviewProvisionRequest, type ProvisionRequest } from './customer-vps-schema.js';
import { assertPreviewProvisioningCapacity, isPreviewMachine } from './customer-vps-preview.js';
import { resolveHostBundleRef } from './customer-vps-host-bundle.js';
import { resolvePreviewServerType } from './customer-vps-config.js';
import {
  DEFAULT_DEVELOPER_TOOLS,
  canonicalizeDeveloperTools,
  defaultDeveloperToolsForServerType,
  developerToolsAllowedForServerType,
} from './developer-tools.js';
import {
  getProvisioningJobByMachineId,
  sealProvisioningPayload,
} from './customer-vps-provisioning-jobs.js';
import {
  bindPrebillingIntentMachine,
  validatePrebillingProvisioningIntent,
} from './prebilling-provisioning-store.js';
import { bindTestSnapshotToPreviewProvisionInTransaction } from './golden-snapshot-preview-test.js';
import type { ProvisionResponse, ProvisionOptions } from './customer-vps-types.js';
import {
  activeProvisionResponse,
  findExistingProvisioningMachine,
  billingUpgradeRequired,
  resolveBillingProvisionContext,
} from './customer-vps-support.js';
import type { CustomerVpsContext } from './customer-vps-context.js';
import { enqueueMetalVmDeletion } from './substrates/metal-vm-deletions.js';
import { neverRegistered } from './substrates/metal-registration-window.js';
import type { CustomerVpsProvisioningDispatcher } from './customer-vps-provisioning-dispatch.js';
import type { PaidMetalBuilder } from './customer-vps-types.js';
import { METAL_SERVER_TYPE } from './substrates/metal-paid-builder.js';

/** Validates a provisioning request and records its machine and durable job. */
export function createCustomerVpsProvisioner(
  context: CustomerVpsContext,
  dispatcher: CustomerVpsProvisioningDispatcher,
  /** Late-bound: startup builds the metal runtime after this service. */
  paidBuilder: () => PaidMetalBuilder | undefined = () => undefined,
) {
  const { deps, machineIdFactory, provisioningJobIdFactory, enqueueProvisioningJob, tokenFactory, postgresPasswordFactory, now, enqueueProviderDeletionTx } = context;

  const unavailable = () => new CustomerVpsError(503, 'provider_unavailable', 'Provisioning unavailable');

  /**
   * A plan whose server type is `metal` (a Studio v2 Builder, spec 2792 LC-3)
   * is a VM on Matrix bare metal. With no room it waits in line; it is never
   * built on Hetzner, and no Hetzner job or row is written for it.
   */
  async function provisionOnMetal(
    request: { clerkUserId: string; handle: string; runtimeSlot: string },
    planSlug: string | undefined,
    developerTools: ProvisionRequest['developerTools'],
  ): Promise<ProvisionResponse> {
    const builder = paidBuilder();
    // Only Builder has a metal shape; any other metal plan cannot be built yet.
    if (!builder || planSlug !== 'matrix_builder') throw unavailable();
    const result = await builder.provision({
      clerkUserId: request.clerkUserId, handle: request.handle, runtimeSlot: request.runtimeSlot,
      ...(developerTools ? { developerTools } : {}),
    });
    const etaSeconds = deps.config.provisionEtaSeconds;
    switch (result.kind) {
      case 'waiting':
        return { machineId: result.machineId, status: 'provisioning', etaSeconds, substrate: 'metal', waiting: 'capacity' };
      case 'machine': {
        const machine = await getUserMachine(deps.db, result.machineId);
        return {
          machineId: result.machineId, status: machine?.status === 'running' ? 'running' : 'provisioning',
          etaSeconds, substrate: 'metal',
        };
      }
      default:
        if (result.error === 'throttled') throw new CustomerVpsError(429, 'retry_throttled', 'Retry later');
        if (result.error === 'retry_exhausted') throw new CustomerVpsError(409, 'retry_exhausted', 'Provisioning retry limit reached');
        if (result.error === 'support_required') throw new CustomerVpsError(409, 'support_required', 'Contact support');
        throw unavailable();
    }
  }

  async function provision(
    input: ProvisionRequest | PreviewProvisionRequest,
    provisioningClass: UserMachineProvisioningClass,
    dispatch: NonNullable<ProvisionOptions['dispatch']> | 'prepare',
    prebillingIntentId?: string,
  ): Promise<ProvisionResponse> {
    if (dispatch === 'prepare' && !deps.db.executor.isTransaction) {
      throw new Error('Preview pair preparation requires an active transaction');
    }
    const dispatchProvisioningJobForRequest = async (jobId: string, _mode: typeof dispatch): Promise<void> => {
      if (dispatch !== 'prepare') await dispatcher.dispatchProvisioningJobForRequest(jobId, dispatch);
    };
    const hasExplicitDeveloperTools = input.developerTools !== undefined;
    const testSnapshotId = provisioningClass === 'preview' && 'testSnapshotId' in input
      ? input.testSnapshotId
      : undefined;
    const previewBundleVersion = provisioningClass === 'preview' && 'bundleVersion' in input
      ? input.bundleVersion
      : undefined;
    if (dispatch !== 'prepare' && [previewBundleVersion, deps.config.imageVersion].some(version => version && isPreviewPairBundle(version))) {
      throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
    }
    const request = {
      ...input,
      runtimeSlot: input.runtimeSlot ?? 'primary',
      developerTools: canonicalizeDeveloperTools(input.developerTools ?? DEFAULT_DEVELOPER_TOOLS),
      accessClerkUserIds: provisioningClass === 'preview' && 'accessClerkUserIds' in input
        ? input.accessClerkUserIds
        : [],
    };
    const requestServerType = 'serverType' in request ? request.serverType : undefined;
    const requestLocation = 'location' in request ? request.location : undefined;
    const reconcilePreviewAccess = async (
      db: PlatformDB,
      machine: UserMachineRecord,
    ): Promise<UserMachineRecord> => {
      if (provisioningClass !== 'preview') return machine;
      if (testSnapshotId) {
        const existingJob = await getProvisioningJobByMachineId(db, machine.machineId);
        const matchesRequestedSnapshot = machine.provisioningClass === 'preview'
          && (machine.sourceSnapshotId === testSnapshotId || existingJob?.snapshotId === testSnapshotId);
        if (!matchesRequestedSnapshot) {
          throw new PreviewSnapshotUnavailableError('existing_machine_snapshot_mismatch');
        }
      }
      await updateUserMachine(db, machine.machineId, {
        accessClerkUserIds: request.accessClerkUserIds,
      });
      return { ...machine, accessClerkUserIds: request.accessClerkUserIds };
    };
    const currentTime = now();
    const machineId = machineIdFactory();
    const jobId = provisioningJobIdFactory();
    const registration = tokenFactory(currentTime, deps.config.registrationTokenTtlMs);
    const postgresPassword = postgresPasswordFactory();
    const encryptedPayload = sealProvisioningPayload({
      registrationToken: registration.token,
      postgresPassword,
    }, deps.config.platformSecret);
    const prebillingIntent = provisioningClass === 'customer' && prebillingIntentId
      ? await validatePrebillingProvisioningIntent(deps.db, {
          intentId: prebillingIntentId,
          clerkUserId: request.clerkUserId,
          runtimeSlot: request.runtimeSlot,
          serverType: requestServerType ?? '',
          regionSlug: `region_${requestLocation ?? deps.config.location}`,
          developerTools: request.developerTools,
          now: currentTime.toISOString(),
        })
      : undefined;
    if (prebillingIntentId && !prebillingIntent) {
      throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
    }
    const billingContext = provisioningClass === 'preview' || prebillingIntent
      ? null
      : await resolveBillingProvisionContext(deps, deps.db, request, currentTime);

    const resolvedServerType = prebillingIntent?.serverType
      ?? billingContext?.serverType
      ?? deps.config.serverType;
    if (
      provisioningClass === 'customer'
      && hasExplicitDeveloperTools
      && !developerToolsAllowedForServerType(resolvedServerType, request.developerTools)
    ) {
      throw new CustomerVpsError(400, 'invalid_state', 'Invalid request');
    }

    if (provisioningClass === 'customer' && resolvedServerType === METAL_SERVER_TYPE) {
      // Prebilling prepares Hetzner servers only; a metal plan is built after payment.
      if (prebillingIntent) throw unavailable();
      const inSlot = await findExistingProvisioningMachine(deps.db, request, provisioningClass);
      // A live Hetzner computer already in the slot is returned below as before.
      if (!inSlot || inSlot.substrate === 'metal' || inSlot.status === 'failed') {
        return provisionOnMetal(request, billingContext?.entitlement.planSlug, hasExplicitDeveloperTools ? request.developerTools : undefined);
      }
    }

    // Validate operator-selected preview bundles before the idempotent existing
    // machine return so retries cannot bypass the immutable release registry.
    const explicitPreviewBundleRef = previewBundleVersion
      ? await resolveHostBundleRef(deps.db, deps.config, undefined, previewBundleVersion)
      : undefined;

    // A non-failed active machine (provisioning/running converge; recovering
    // is rejected by activeProvisionResponse). A `failed` row is retryable, so
    // it must NOT short-circuit here — it is retired inside the transaction.
    const existingBeforeBundleResolve = await findExistingProvisioningMachine(
      deps.db,
      request,
      provisioningClass,
    );
    if (
      existingBeforeBundleResolve
      && existingBeforeBundleResolve.status !== 'failed'
      && !(provisioningClass === 'preview' && existingBeforeBundleResolve.runtimeSlot !== request.runtimeSlot)
      && (provisioningClass === 'customer' || existingBeforeBundleResolve.provisioningClass === 'preview')
    ) {
      if (prebillingIntentId && existingBeforeBundleResolve.prebillingIntentId !== prebillingIntentId) {
        throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
      }
      const reconciled = await reconcilePreviewAccess(deps.db, existingBeforeBundleResolve);
      const existingJob = await getProvisioningJobByMachineId(deps.db, existingBeforeBundleResolve.machineId);
      if (existingJob && (existingJob.status === 'queued' || existingJob.status === 'running')) {
        await dispatchProvisioningJobForRequest(existingJob.jobId, dispatch);
      }
      return activeProvisionResponse(reconciled, deps.config.provisionEtaSeconds);
    }

    const bundleRef = explicitPreviewBundleRef
      ?? await resolveHostBundleRef(deps.db, deps.config, testSnapshotId);

    let provisionRow: { existing: UserMachineRecord | null };
    try {
      provisionRow = await withAccountDeletionAdmission(deps.db, request.clerkUserId, async (trx) => {
      // Preview capacity and customer entitlement checks share the owner lock
      // with insertion so concurrent platform instances cannot over-allocate.
      if (billingContext || prebillingIntent || provisioningClass === 'preview') {
        await lockUserMachineProvisioning(trx, request.clerkUserId);
      }
      const transactionPrebillingIntent = prebillingIntentId
        ? await validatePrebillingProvisioningIntent(trx, {
            intentId: prebillingIntentId,
            clerkUserId: request.clerkUserId,
            runtimeSlot: request.runtimeSlot,
            serverType: requestServerType ?? '',
            regionSlug: `region_${requestLocation ?? deps.config.location}`,
            developerTools: request.developerTools,
            now: currentTime.toISOString(),
          })
        : undefined;
      if (prebillingIntentId && !transactionPrebillingIntent) {
        throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
      }
      const transactionBillingContext = provisioningClass === 'preview' || transactionPrebillingIntent
        ? null
        : await resolveBillingProvisionContext(deps, trx, request, currentTime);
      const existing = await findExistingProvisioningMachine(trx, request, provisioningClass);
      const retireFailedProvisioningMachine = async (failedMachine: UserMachineRecord): Promise<void> => {
        await retireUserMachine(trx, failedMachine.machineId, currentTime.toISOString());
        // A failed free metal build replaced by a paid build: queue its VM teardown.
        if (failedMachine.substrate === 'metal' && failedMachine.metalHostId) {
          await enqueueMetalVmDeletion(trx, {
            metalHostId: failedMachine.metalHostId,
            machineId: failedMachine.machineId,
            generation: failedMachine.generation,
            metalVmId: failedMachine.metalVmId,
            reason: 'failed_retry_retire',
            now: currentTime,
          });
        }
        if (failedMachine.hetznerServerId !== null) {
          await enqueueProviderDeletionTx(trx, {
            providerServerId: failedMachine.hetznerServerId,
            reason: 'failed_retry_retire',
            machineId: failedMachine.machineId,
            handle: request.handle,
            detail: 'retiring failed machine before retry',
          });
        }
      };
      let attempt = 1;
      if (existing) {
        if (existing.status !== 'failed') {
          if (prebillingIntentId && existing.prebillingIntentId !== prebillingIntentId) {
            throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
          }
          if (testSnapshotId) {
            await reconcilePreviewAccess(trx, existing);
          }
          if (provisioningClass === 'preview' && existing.runtimeSlot !== request.runtimeSlot) {
            const failedExact = await getActiveUserMachineByClerkId(
              trx,
              request.clerkUserId,
              request.runtimeSlot,
            );
            if (failedExact?.status === 'failed' && failedExact.handle === request.handle) {
              await retireFailedProvisioningMachine(failedExact);
            }
          }
          if (provisioningClass === 'preview' && existing.provisioningClass !== 'preview') {
            const retainedMachines = await listNonDeletedUserMachinesByClerkId(trx, request.clerkUserId);
            assertPreviewProvisioningCapacity(retainedMachines, deps.config.previewProvisioningLimit);
            await updateUserMachine(trx, existing.machineId, {
              provisioningClass: 'preview',
              accessClerkUserIds: request.accessClerkUserIds,
            });
            return {
              existing: {
                ...existing,
                provisioningClass: 'preview' as const,
                accessClerkUserIds: request.accessClerkUserIds,
              },
            };
          }
          return { existing: await reconcilePreviewAccess(trx, existing) };
        }
        // The active slot is held by a failed attempt. Retire it, enqueue its
        // server for reaping, and provision a fresh one — all in one
        // transaction so the unique (clerk, slot) slot is satisfied at every
        // instant, the user is never blocked, and the retired server is never
        // orphaned (a failed enqueue rolls back the whole retry).
        // Free metal builds keep their own ceiling (metal-provisioner); a paid
        // build that replaces one starts its own count.
        // A free metal computer that once ran holds the owner's data on its VM
        // disk: never retire it to make room for a paid build; support decides.
        if (existing.substrate === 'metal' && !neverRegistered(existing)) {
          throw new CustomerVpsError(409, 'support_required', 'Contact support');
        }
        attempt = existing.substrate === 'metal' ? 1 : existing.attempt + 1;
        if (attempt > deps.config.maxProvisionAttempts) {
          throw new CustomerVpsError(409, 'retry_exhausted', 'Provisioning retry limit reached');
        }
        if (provisioningClass === 'preview' && request.runtimeSlot !== 'preview') {
          const failedLegacy = await getActiveUserMachineByClerkId(
            trx,
            request.clerkUserId,
            'preview',
          );
          if (
            failedLegacy?.status === 'failed'
            && failedLegacy.handle === request.handle
            && failedLegacy.machineId !== existing.machineId
          ) {
            await retireFailedProvisioningMachine(failedLegacy);
          }
        }
        await retireFailedProvisioningMachine(existing);
      }
      if (provisioningClass === 'preview') {
        const retainedMachines = await listNonDeletedUserMachinesByClerkId(trx, request.clerkUserId);
        assertPreviewProvisioningCapacity(retainedMachines, deps.config.previewProvisioningLimit);
      } else if (transactionBillingContext?.entitlement.source === 'override') {
        const activeMachines = await listActiveUserMachinesByClerkId(trx, request.clerkUserId);
        const customerMachines = activeMachines.filter((machine) => !isPreviewMachine(machine));
        if (customerMachines.length >= transactionBillingContext.entitlement.maxRuntimeSlots) {
          throw billingUpgradeRequired();
        }
      }
      const location = ('location' in request ? request.location : undefined) ?? deps.config.location;
      const serverType = provisioningClass === 'preview'
        ? resolvePreviewServerType(deps.config, location)
        : transactionPrebillingIntent?.serverType
          ?? transactionBillingContext?.serverType
          ?? deps.config.serverType;
      // `metal` is a substrate, not a Hetzner type: the slot changed since the
      // routing above, so refuse instead of asking Hetzner for it.
      if (serverType === METAL_SERVER_TYPE) throw unavailable();
      const developerTools = provisioningClass === 'customer' && !hasExplicitDeveloperTools
        ? defaultDeveloperToolsForServerType(serverType)
        : request.developerTools;
      if (
        provisioningClass === 'customer'
        && !developerToolsAllowedForServerType(serverType, developerTools)
      ) {
        throw new CustomerVpsError(400, 'invalid_state', 'Invalid request');
      }
      await insertUserMachine(trx, {
        machineId,
        clerkUserId: request.clerkUserId,
        handle: request.handle,
        runtimeSlot: request.runtimeSlot,
        provisioningClass,
        accessClerkUserIds: request.accessClerkUserIds,
        status: 'provisioning',
        imageVersion: bundleRef.imageVersion,
        serverType,
        location,
        developerTools,
        registrationTokenHash: registration.hash,
        registrationTokenExpiresAt: registration.expiresAt,
        provisionedAt: currentTime.toISOString(),
        attempt,
        activationState: transactionPrebillingIntent ? 'awaiting_billing' : 'authorized',
        prebillingIntentId: transactionPrebillingIntent?.id ?? null,
      });
      await enqueueProvisioningJob(trx, {
        jobId,
        machineId,
        encryptedPayload,
        availableAt: currentTime.toISOString(),
        createdAt: currentTime.toISOString(),
        authorizationBasis: transactionPrebillingIntent ? 'prebilling_intent' : 'billing_entitlement',
        prebillingIntentId: transactionPrebillingIntent?.id ?? null,
      });
      if (transactionPrebillingIntent && !await bindPrebillingIntentMachine(trx, {
        intentId: transactionPrebillingIntent.id,
        machineId,
        expectedRevision: transactionPrebillingIntent.revision,
        now: currentTime.toISOString(),
      })) {
        throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
      }
      if (testSnapshotId) {
        const bound = await bindTestSnapshotToPreviewProvisionInTransaction(trx, {
          snapshotId: testSnapshotId,
          targetBundleVersion: bundleRef.imageVersion,
          serverType,
          machineId,
          provisioningJobId: jobId,
          now: currentTime.toISOString(),
        }, deps.config.goldenSnapshots);
        if (!bound) {
          throw new PreviewSnapshotUnavailableError('snapshot_binding_failed');
        }
      }
      return { existing: null };
      });
    } catch (err: unknown) {
      // The outer pair transaction owns rollback; convergence outside it could
      // hide the second member failure or reuse an aborted transaction.
      if (dispatch === 'prepare') throw err;
      const errorCode = err instanceof Error
        ? (err as Error & { code?: unknown }).code
        : undefined;
      const errorMessage = err instanceof Error ? err.message : '';
      const raceLookupAttempts = errorCode === '23505'
        || errorMessage.includes('idx_user_machines_clerk_slot_active')
        || errorMessage.includes('current transaction is aborted')
        ? 3
        : 1;
      let concurrent: UserMachineRecord | undefined;
      for (let attempt = 0; attempt < raceLookupAttempts; attempt += 1) {
        try {
          concurrent = await findExistingProvisioningMachine(deps.db, request, provisioningClass);
        } catch (lookupErr: unknown) {
          logCustomerVpsError('provisioning convergence lookup unavailable', lookupErr);
          throw err;
        }
        if (concurrent?.status !== 'failed') break;
        if (attempt + 1 < raceLookupAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      if (
        concurrent
        && concurrent.status !== 'failed'
        && !(provisioningClass === 'preview' && concurrent.runtimeSlot !== request.runtimeSlot)
        && (provisioningClass === 'customer' || concurrent.provisioningClass === 'preview')
      ) {
        const reconciled = await reconcilePreviewAccess(deps.db, concurrent);
        const concurrentJob = await getProvisioningJobByMachineId(deps.db, concurrent.machineId);
        if (concurrentJob && (concurrentJob.status === 'queued' || concurrentJob.status === 'running')) {
          await dispatchProvisioningJobForRequest(concurrentJob.jobId, dispatch);
        }
        return activeProvisionResponse(reconciled, deps.config.provisionEtaSeconds);
      }
      throw err;
    }
    if (provisionRow.existing) {
      const existingJob = await getProvisioningJobByMachineId(deps.db, provisionRow.existing.machineId);
      if (existingJob && (existingJob.status === 'queued' || existingJob.status === 'running')) {
        await dispatchProvisioningJobForRequest(existingJob.jobId, dispatch);
      }
      return activeProvisionResponse(provisionRow.existing, deps.config.provisionEtaSeconds);
    }

    await dispatchProvisioningJobForRequest(jobId, dispatch);

    return {
      machineId,
      status: 'provisioning',
      etaSeconds: deps.config.provisionEtaSeconds,
    };
  }

  return { provision };
}
