import { markPairCreateIntent, releasePairProvisioningPass, clearRejectedPairCreateIntent } from "./customer-vps-pair-jobs.js";
import { withAccountDeletionAdmission } from './account-deletion/admission.js';
import { PAIR_PREVIEW_HANDLE_PATTERN } from '@matrix-os/clerk-sync';
/** Customer VPS provisioning job dispatch, split from customer-vps.ts. */
import { randomUUID } from 'node:crypto';
import { DEFAULT_CLOUD_INIT_TEMPLATE, buildHostConfig } from './customer-vps-host-config.js';
import type { PlatformDB } from './db.js';
import { getUserMachine, runInPlatformTransaction, updateUserMachine } from './db.js';
import {
  CustomerVpsError,
  DefinitiveProviderRejectionError,
  PreviewSnapshotUnavailableError,
  genericProviderError,
  customerVpsLogOwner,
  logCustomerVpsError,
} from './customer-vps-errors.js';
import { renderCloudInitTemplate } from './customer-vps-cloud-init.js';
import {
  assertHostBundleSupportsServerImage,
  hostBundleUrlForImageVersion,
  type ServerCreateImage,
} from './customer-vps-host-bundle.js';
import {
  claimProvisioningJob,
  completeProvisioningJob,
  failProvisioningJob,
  getProvisioningJob,
  listDispatchableProvisioningJobs,
  MAX_PROVISIONING_JOB_ATTEMPTS,
  openProvisioningPayload,
} from './customer-vps-provisioning-jobs.js';
import {
  isProvisioningJobAuthorized,
  persistProvisioningClaimMutation,
} from './customer-vps-prebilling.js';
import {
  chooseProvisioningImage,
  fallbackProvisioningImage,
  type ProvisioningImageDecision,
} from './golden-snapshot-activation.js';
import {
  createGoldenSnapshotCreateIntent,
  getGoldenSnapshot,
  markGoldenSnapshotCreateIntentAccepted,
  releaseGoldenSnapshotLeaseInTransaction,
} from './golden-snapshot-repository.js';
import {
  createPreviewTestSnapshotCreateIntent,
  isPreviewTestSnapshotDecision,
  resolvePersistedProvisioningImage,
} from './golden-snapshot-preview-test.js';
import type { ProvisionOptions } from './customer-vps-types.js';
import {
  PROVISIONING_JOB_LEASE_MS,
  PROVISIONING_CREATE_ACTION_POLL_ATTEMPTS,
  PROVISIONING_CREATE_ACTION_POLL_INTERVAL_MS,
  isAmbiguousProviderCreateError,
  toFailureCode,
  buildServerName,
  assertMachineProviderMutationAllowed,
  sleep,
} from './customer-vps-support.js';
import type { CustomerVpsContext } from './customer-vps-context.js';
import type { HetznerClient } from './customer-vps-hetzner.js';

/** Claims durable provisioning jobs and creates their provider servers. */
export function createCustomerVpsProvisioningDispatcher(context: CustomerVpsContext,
  pair?: { browserOrigin:string; signal: AbortSignal; authorizePair: (machineId: string, jobId: string) => Promise<boolean> }) {
  const { deps, scheduleProvisioningDispatch, now, queueProviderDeletion, enqueueProviderDeletionTx } = context;

  async function waitForProvisioningCreateAction(actionId: number): Promise<'success' | 'error' | 'pending'> {
    const attempts = pair ? 1 : PROVISIONING_CREATE_ACTION_POLL_ATTEMPTS;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let action;
      try {
        action = await deps.hetzner.getAction(actionId);
      } catch (err: unknown) {
        logCustomerVpsError(`provision create action refresh failed actionId=${actionId}`, err, {}, 'INFO');
        return 'pending';
      }
      if (action?.status === 'success') return 'success';
      if (action?.status === 'error') return 'error';
      if (attempt + 1 < attempts) {
        await sleep(PROVISIONING_CREATE_ACTION_POLL_INTERVAL_MS);
      }
    }
    return 'pending';
  }

  async function dispatchProvisioningJob(
    jobId: string,
    propagateFailure: boolean,
  ): Promise<'completed' | 'failed' | 'skipped' | 'pending'> {
    const claimedAt = now();
    const pendingJob = await getProvisioningJob(deps.db, jobId);
    const pendingMachine = pendingJob ? await getUserMachine(deps.db, pendingJob.machineId) : undefined;
    // Pair jobs require an isolated, independently verified authority adapter.
    // The ordinary worker must never boot one with customer configuration.
    if (pendingMachine && PAIR_PREVIEW_HANDLE_PATTERN.test(pendingMachine.handle)) {
      if (!pair || !await pair.authorizePair(pendingMachine.machineId, jobId)) return 'skipped';
    } else if (pair) return 'skipped';
    if (
      pendingJob?.status === 'running'
      && pendingJob.attempts >= MAX_PROVISIONING_JOB_ATTEMPTS
      && pendingJob.leaseExpiresAt
      && pendingJob.leaseExpiresAt <= claimedAt.toISOString()
    ) {
      await runInPlatformTransaction(deps.db, async (trx) => {
        await updateUserMachine(trx, pendingJob.machineId, {
          status: 'failed',
          failureCode: 'retry_exhausted',
          failureAt: claimedAt.toISOString(),
        });
        await failProvisioningJob(
          trx,
          pendingJob.jobId,
          claimedAt.toISOString(),
          'retry_exhausted',
        );
      });
      if (propagateFailure) {
        throw new CustomerVpsError(500, 'retry_exhausted', 'Provisioning failed');
      }
      return 'failed';
    }
    const job = await claimProvisioningJob(
      deps.db,
      jobId,
      claimedAt.toISOString(),
      new Date(claimedAt.getTime() + PROVISIONING_JOB_LEASE_MS).toISOString(),
    );
    if (!job) return 'skipped';

    const row = await getUserMachine(deps.db, job.machineId);
    if (!row || row.deletedAt || row.status !== 'provisioning' || !job.encryptedPayload) {
      const failedAt = now().toISOString();
      await failProvisioningJob(deps.db, job.jobId, failedAt, 'invalid_state');
      if (row && !row.deletedAt && row.status === 'provisioning') {
        await updateUserMachine(deps.db, row.machineId, {
          status: 'failed',
          failureCode: 'invalid_state',
          failureAt: failedAt,
        });
      }
      if (propagateFailure) {
        throw new CustomerVpsError(500, 'invalid_state', 'Provisioning failed');
      }
      return 'failed';
    }
    const rowOwner = customerVpsLogOwner(row);

    if (!await isProvisioningJobAuthorized(deps.db, job, row, now().toISOString())) {
        const failedAt = now().toISOString();
        await failProvisioningJob(deps.db, job.jobId, failedAt, 'authorization_expired');
        await updateUserMachine(deps.db, row.machineId, {
          status: 'failed',
          failureCode: 'authorization_expired',
          failureAt: failedAt,
        });
        if (propagateFailure) {
          throw new CustomerVpsError(409, 'invalid_state', 'Provisioning unavailable');
        }
        return 'failed';
    }

    let serverIdForCompensation: number | null = null;
    let admissionCommitFailedWithKnownResult = false;
    const createAdmittedServer = async (
      input: Parameters<HetznerClient['createServer']>[0],
      target: ServerCreateImage,
    ) => {
      let created: Awaited<ReturnType<HetznerClient['createServer']>> | undefined;
      // The persisted bundle and the image this create boots, checked last.
      await assertHostBundleSupportsServerImage(deps.db, target);
      try {
        if (pair) {
          await withAccountDeletionAdmission(deps.db, row.clerkUserId, async () => undefined);
          if (!await pair.authorizePair(row.machineId, job.jobId)) throw new Error('Pair provisioning unavailable');
          await markPairCreateIntent(deps.db, job, now().toISOString());
          created = await deps.hetzner.createServer(input);
          return created;
        }
        return await withAccountDeletionAdmission(deps.db, row.clerkUserId, async () => {
          created = await deps.hetzner.createServer(input);
          return created;
        });
      } catch (error: unknown) {
        if (created) {
          serverIdForCompensation = created.id;
          admissionCommitFailedWithKnownResult = true;
        }
        throw error;
      }
    };
    let adoptedExistingServer = false;
    const persistWhileProvisioningClaimIsActive = async (
      mutate: (trx: PlatformDB) => Promise<void>,
    ) => persistProvisioningClaimMutation(
      deps.db,
      { machineId: row.machineId, jobId: job.jobId, mutate },
    );
    const reconcileServerAfterLostClaim = async (
      server: { id: number },
      prebillingCleanupWon: boolean,
    ): Promise<'failed'> => {
      if (!prebillingCleanupWon) {
        throw new Error('Provisioning job lost its active claim');
      }
      try {
        await deps.hetzner.deleteServer(server.id);
        if (await deps.hetzner.getServer(server.id)) {
          await enqueueProviderDeletionTx(deps.db, {
            providerServerId: server.id,
            reason: 'prebilling_cleanup_race',
            machineId: row.machineId,
            handle: row.handle,
            detail: 'provider server remained after signed checkout cleanup',
          });
        }
      } catch (cleanupErr: unknown) {
        logCustomerVpsError('prebilling cleanup race provider deletion failed', cleanupErr, rowOwner, 'INFO');
        await queueProviderDeletion({
          providerServerId: server.id,
          reason: 'prebilling_cleanup_race',
          machineId: row.machineId,
          handle: row.handle,
          err: cleanupErr,
        });
      }
      serverIdForCompensation = null;
      return 'failed';
    };
    try {
      const payload = openProvisioningPayload(job.encryptedPayload, deps.config.platformSecret);
      const imageVersion = row.imageVersion ?? deps.config.imageVersion;
      let imageDecision: ProvisioningImageDecision;
      let transitionedToFallback = false;
      let effectiveProviderCreateActionId = job.providerCreateActionId;
      if (job.imageSource === 'snapshot' && job.snapshotId && job.snapshotLeaseId) {
        const resolved = await resolvePersistedProvisioningImage({
          db: deps.db,
          config: deps.config.goldenSnapshots,
          machine: row,
          job,
          imageVersion,
          claimedAt,
        });
        imageDecision = resolved.imageDecision;
        transitionedToFallback = resolved.transitionedToFallback;
        effectiveProviderCreateActionId = resolved.effectiveProviderCreateActionId;
      } else if (job.imageSource === 'clean_image') {
        imageDecision = {
          imageSource: 'clean_image',
          targetBundleVersion: imageVersion,
          targetBundleSha256: job.targetBundleSha256 ?? '0'.repeat(64),
        };
      } else {
        imageDecision = await chooseProvisioningImage(deps.db, deps.config.goldenSnapshots, {
          jobId: job.jobId,
          machineId: row.machineId,
          targetBundleVersion: imageVersion,
          serverType: row.serverType ?? deps.config.serverType,
          purpose: 'provision',
          leaseId: randomUUID(),
          now: claimedAt.toISOString(),
        });
      }
      if (deps.config.goldenSnapshots.enabled
        && imageDecision.targetBundleSha256 === '0'.repeat(64)) {
        throw new CustomerVpsError(503, 'provider_unavailable', 'Provisioning unavailable');
      }
      if (!row.registrationTokenExpiresAt) {
        throw new CustomerVpsError(409, 'registration_rejected', 'Registration rejected');
      }
      const hostConfig = buildHostConfig(
        deps.config,
        {
          clerkUserId: row.clerkUserId,
          handle: row.handle,
          runtimeSlot: row.runtimeSlot,
          developerTools: row.developerTools,
          provisioningClass: row.provisioningClass,
        },
        row.machineId,
        payload.registrationToken,
        row.registrationTokenExpiresAt,
        payload.postgresPassword,
        {
          imageVersion,
          hostBundleUrl: hostBundleUrlForImageVersion(deps.config, imageVersion),
        },
        row.runtimeTokenEpoch,
        pair ? {browserOrigin:pair.browserOrigin} : undefined,
      );
      const userData = renderCloudInitTemplate(
        deps.cloudInitTemplate ?? DEFAULT_CLOUD_INIT_TEMPLATE,
        {
          ...hostConfig,
          imageSource: imageDecision.imageSource,
          targetBundleSha256: imageDecision.targetBundleSha256 === '0'.repeat(64) ? '' : imageDecision.targetBundleSha256,
          snapshotSourceVersion: imageDecision.imageSource === 'snapshot' ? imageDecision.sourceBundleVersion : '',
        },
      );
      let existingServers = deps.hetzner.listServersByLabel
        ? (await deps.hetzner.listServersByLabel(`machine_id=${row.machineId}`))
          .toSorted((left, right) => left.id - right.id)
        : [];
      if (imageDecision.imageSource === 'clean_image' && (job.fallbackReason || transitionedToFallback)) {
        const staleSnapshotServers = existingServers.filter((candidate) => candidate.labels?.snapshot_id);
        for (const stale of staleSnapshotServers) {
          try {
            await deps.hetzner.deleteServer(stale.id);
            if (await deps.hetzner.getServer(stale.id)) return 'pending';
          } catch (cleanupErr: unknown) {
            logCustomerVpsError('snapshot fallback server cleanup failed', cleanupErr, rowOwner, 'INFO');
            await queueProviderDeletion({
              providerServerId: stale.id, reason: 'snapshot_fallback_server',
              machineId: row.machineId, handle: row.handle, err: cleanupErr,
            });
            return 'pending';
          }
        }
        existingServers = existingServers.filter((candidate) => !candidate.labels?.snapshot_id);
      }
      const selectedSnapshotId = imageDecision.imageSource === 'snapshot' ? imageDecision.snapshotId : undefined;
      const matchingServers = selectedSnapshotId
        ? existingServers.filter((server) => server.labels?.snapshot_id === selectedSnapshotId)
        : existingServers.filter((server) => !server.labels?.snapshot_id);
      if (existingServers.length > 0 && matchingServers.length === 0) {
        throw new Error('Existing provider server image provenance is ambiguous');
      }
      let existingServer = matchingServers[0];
      if (!existingServer && isPreviewTestSnapshotDecision(imageDecision)
        && effectiveProviderCreateActionId !== null) {
        const persistedServer = row.hetznerServerId === null
          ? null
          : await deps.hetzner.getServer(row.hetznerServerId);
        if (persistedServer) {
          if (persistedServer.labels?.machine_id !== row.machineId
            || persistedServer.labels?.snapshot_id !== imageDecision.snapshotId) {
            throw new Error('Persisted preview-test server provenance is ambiguous');
          }
          existingServer = persistedServer;
        } else {
          const priorCreateResult = await waitForProvisioningCreateAction(
            effectiveProviderCreateActionId,
          );
          if (priorCreateResult === 'pending') return 'pending';
          throw new PreviewSnapshotUnavailableError('provider_create_action_rejected');
        }
      }
      const createInput = {
          name: buildServerName(row.handle),
          serverType: row.serverType ?? deps.config.serverType,
          location: row.location ?? deps.config.location,
          userData,
          labels: {
            app: 'matrix-os',
            clerk_user_id: row.clerkUserId,
            runtime_slot: row.runtimeSlot,
            machine_id: row.machineId,
            image_source: imageDecision.imageSource,
            ...(imageDecision.imageSource === 'snapshot' ? { snapshot_id: imageDecision.snapshotId } : {}),
          },
          image: imageDecision.imageSource === 'snapshot' ? imageDecision.providerImageId : deps.config.image,
        };
      let snapshotBaseImage: string | undefined;
      let server = existingServer;
      // An interrupted POST may still create a labeled server. Preserve its intent
      // until adoption/cleanup proves its outcome; absence in one list is no retry permit.
      if (pair && !server && job.activationStep === 'creating') return 'pending';
      if (!server) {
        await assertMachineProviderMutationAllowed(
          deps,
          row,
          createInput.serverType,
          now(),
          job.authorizationBasis,
        );
        try {
          if (imageDecision.imageSource === 'snapshot') {
            const selectableSnapshot = await getGoldenSnapshot(deps.db, imageDecision.snapshotId);
            if (selectableSnapshot?.state !== 'ready'
              || selectableSnapshot.providerImageId !== imageDecision.providerImageId) {
              if (isPreviewTestSnapshotDecision(imageDecision)) {
                throw new PreviewSnapshotUnavailableError('pre_create_snapshot_changed');
              }
              throw new CustomerVpsError(409, 'snapshot_clone_rejected', 'Provisioning image unavailable');
            }
            snapshotBaseImage = selectableSnapshot.compatibility.baseImage;
            const intent = isPreviewTestSnapshotDecision(imageDecision)
              ? await createPreviewTestSnapshotCreateIntent(deps.db, {
                  intentId: randomUUID(), snapshotId: imageDecision.snapshotId,
                  leaseId: imageDecision.snapshotLeaseId, machineId: row.machineId,
                  providerImageId: imageDecision.providerImageId,
                  now: now().toISOString(),
                })
              : await createGoldenSnapshotCreateIntent(deps.db, {
                  intentId: randomUUID(), snapshotId: imageDecision.snapshotId,
                  leaseId: imageDecision.snapshotLeaseId, machineId: row.machineId,
                  purpose: 'provision', rolloutGeneration: imageDecision.rolloutGeneration,
                  now: now().toISOString(),
                });
            if (!intent || intent.state === 'denied') {
              if (isPreviewTestSnapshotDecision(imageDecision)) {
                throw new PreviewSnapshotUnavailableError(
                  intent?.state === 'denied' ? 'create_intent_denied' : 'create_intent_unavailable',
                );
              }
              throw new CustomerVpsError(409, 'snapshot_clone_rejected', 'Provisioning image unavailable');
            }
          }
          server = await createAdmittedServer(createInput, {
            bundleVersion: imageVersion,
            baseImage: snapshotBaseImage ?? deps.config.image,
          });
          if (imageDecision.imageSource === 'snapshot') {
            const accepted = await markGoldenSnapshotCreateIntentAccepted(
              deps.db, imageDecision.snapshotLeaseId, server.createActionId ?? null, now().toISOString(),
            );
            if (!accepted || accepted.state === 'denied') {
              try {
                await deps.hetzner.deleteServer(server.id);
              } catch (cleanupErr: unknown) {
                await queueProviderDeletion({
                  providerServerId: server.id, reason: 'denied_snapshot_create',
                  machineId: row.machineId, handle: row.handle, err: cleanupErr,
                });
              }
              if (isPreviewTestSnapshotDecision(imageDecision)) {
                throw new PreviewSnapshotUnavailableError(
                  accepted?.state === 'denied' ? 'create_intent_denied' : 'create_intent_unavailable',
                );
              }
              throw new CustomerVpsError(409, 'snapshot_clone_rejected', 'Provisioning image unavailable');
            }
          }
        } catch (createErr: unknown) {
          if (admissionCommitFailedWithKnownResult) throw createErr;
          if (pair && createErr instanceof DefinitiveProviderRejectionError) throw createErr;
          if (isAmbiguousProviderCreateError(createErr)) {
            logCustomerVpsError('provision create outcome is ambiguous; awaiting exact-label reconciliation', createErr, rowOwner, 'INFO');
            return 'pending';
          }
          if (!(createErr instanceof CustomerVpsError)
            || createErr.code !== 'snapshot_clone_rejected'
            || imageDecision.imageSource !== 'snapshot') throw createErr;
          if (isPreviewTestSnapshotDecision(imageDecision)) throw createErr;
          await fallbackProvisioningImage(deps.db, {
            jobId: job.jobId,
            reason: 'clone_rejected',
            now: now().toISOString(),
          });
          effectiveProviderCreateActionId = null;
          imageDecision = {
            imageSource: 'clean_image',
            targetBundleVersion: imageDecision.targetBundleVersion,
            targetBundleSha256: imageDecision.targetBundleSha256,
          };
          await assertMachineProviderMutationAllowed(
            deps,
            row,
            createInput.serverType,
            now(),
            job.authorizationBasis,
          );
          try {
            server = await createAdmittedServer({
              name: createInput.name,
              serverType: createInput.serverType,
              location: createInput.location,
              image: deps.config.image,
              userData: renderCloudInitTemplate(
                deps.cloudInitTemplate ?? DEFAULT_CLOUD_INIT_TEMPLATE,
                {
                  ...hostConfig,
                  imageSource: 'clean_image',
                  targetBundleSha256: imageDecision.targetBundleSha256,
                  snapshotSourceVersion: '',
                },
              ),
              labels: {
                app: 'matrix-os', clerk_user_id: row.clerkUserId, runtime_slot: row.runtimeSlot,
                machine_id: row.machineId, image_source: 'clean_image',
              },
            }, { bundleVersion: imageVersion, baseImage: deps.config.image });
          } catch (fallbackCreateErr: unknown) {
            if (admissionCommitFailedWithKnownResult) throw fallbackCreateErr;
            if (isAmbiguousProviderCreateError(fallbackCreateErr)) {
              logCustomerVpsError(
                'clean fallback create outcome is ambiguous; awaiting exact-label reconciliation',
                fallbackCreateErr,
                rowOwner,
                'INFO',
              );
              return 'pending';
            }
            throw fallbackCreateErr;
          }
        }
      }
      adoptedExistingServer = Boolean(existingServer);
      if (!adoptedExistingServer) serverIdForCompensation = server.id;
      for (const duplicate of matchingServers.slice(1)) {
        try {
          await deps.hetzner.deleteServer(duplicate.id);
        } catch (cleanupErr: unknown) {
          logCustomerVpsError('duplicate provisioning server cleanup failed', cleanupErr, rowOwner, 'INFO');
          await queueProviderDeletion({
            providerServerId: duplicate.id,
            reason: 'duplicate_provisioning_server',
            machineId: row.machineId,
            handle: row.handle,
            err: cleanupErr,
          });
        }
      }
      const createActionId = effectiveProviderCreateActionId ?? server.createActionId ?? null;
      if (adoptedExistingServer && createActionId === null && server.status !== 'running') {
        const observedAt = now().toISOString();
        const observation = await persistWhileProvisioningClaimIsActive(async (trx) => {
          await updateUserMachine(trx, row.machineId, {
            hetznerServerId: server!.id,
            publicIPv4: server!.publicIPv4,
            publicIPv6: server!.publicIPv6,
          });
          await trx.executor.updateTable('provisioning_jobs').set({
            activation_step: 'creating', updated_at: observedAt,
          }).where('job_id', '=', job.jobId).where('status', '=', 'running').executeTakeFirstOrThrow();
        });
        if (observation.alreadyCompleted) return 'completed';
        if (!observation.persisted) {
          return reconcileServerAfterLostClaim(server, observation.prebillingCleanupWon);
        }
        return 'pending';
      }
      if (createActionId !== null) {
        if (effectiveProviderCreateActionId === null) {
          const observedAt = now().toISOString();
          const observation = await persistWhileProvisioningClaimIsActive(async (trx) => {
            await updateUserMachine(trx, row.machineId, {
              hetznerServerId: server!.id,
              publicIPv4: server!.publicIPv4,
              publicIPv6: server!.publicIPv6,
            });
            await trx.executor.updateTable('provisioning_jobs').set({
              provider_create_action_id: createActionId,
              activation_step: 'creating',
              updated_at: observedAt,
            }).where('job_id', '=', job.jobId).where('status', '=', 'running').executeTakeFirstOrThrow();
          });
          if (observation.alreadyCompleted) return 'completed';
          if (!observation.persisted) {
            return reconcileServerAfterLostClaim(server, observation.prebillingCleanupWon);
          }
        }
        const createResult = await waitForProvisioningCreateAction(createActionId);
        if (createResult === 'pending') return 'pending';
        if (createResult === 'error') {
          if (imageDecision.imageSource !== 'snapshot') {
            throw new Error('Provider create action failed');
          }
          if (isPreviewTestSnapshotDecision(imageDecision)) {
            try {
              await deps.hetzner.deleteServer(server.id);
              if (await deps.hetzner.getServer(server.id)) {
                await enqueueProviderDeletionTx(deps.db, {
                  providerServerId: server.id,
                  reason: 'rejected_snapshot_clone',
                  machineId: row.machineId,
                  handle: row.handle,
                  detail: 'rejected preview-test snapshot clone deletion pending',
                });
              }
              serverIdForCompensation = null;
            } catch (cleanupErr: unknown) {
              logCustomerVpsError('rejected preview-test snapshot clone cleanup failed', cleanupErr, rowOwner, 'INFO');
              await enqueueProviderDeletionTx(deps.db, {
                providerServerId: server.id,
                reason: 'rejected_snapshot_clone',
                machineId: row.machineId,
                handle: row.handle,
                detail: 'rejected preview-test snapshot clone cleanup failed',
              });
              serverIdForCompensation = null;
            }
            throw new PreviewSnapshotUnavailableError('provider_create_action_rejected');
          }
          await fallbackProvisioningImage(deps.db, {
            jobId: job.jobId, reason: 'clone_rejected', now: now().toISOString(),
          });
          try {
            await deps.hetzner.deleteServer(server.id);
            if (await deps.hetzner.getServer(server.id)) return 'pending';
          } catch (cleanupErr: unknown) {
            logCustomerVpsError('rejected snapshot clone cleanup failed', cleanupErr, rowOwner, 'INFO');
            await queueProviderDeletion({
              providerServerId: server.id, reason: 'rejected_snapshot_clone',
              machineId: row.machineId, handle: row.handle, err: cleanupErr,
            });
          }
          return 'pending';
        }
      }
      const completedAt = now().toISOString();
      const completion = await persistWhileProvisioningClaimIsActive(async (trx) => {
        await updateUserMachine(trx, row.machineId, {
          hetznerServerId: server.id,
          publicIPv4: server.publicIPv4,
          publicIPv6: server.publicIPv6,
        });
        await trx.executor.updateTable('provisioning_jobs').set({
          provider_create_action_id: server.createActionId ?? null,
          updated_at: completedAt,
        }).where('job_id', '=', job.jobId).where('status', '=', 'running').execute();
        const completed = await completeProvisioningJob(trx, job.jobId, completedAt);
        if (!completed) {
          const settledJob = await getProvisioningJob(trx, job.jobId);
          if (settledJob?.status !== 'completed') {
            throw new Error('Provisioning job completion lost its lease');
          }
        }
      });
      if (completion.alreadyCompleted) return 'completed';
      if (!completion.persisted) {
        return reconcileServerAfterLostClaim(server, completion.prebillingCleanupWon);
      }
      return 'completed';
    } catch (err: unknown) {
      if (pair?.signal.aborted && !(err instanceof DefinitiveProviderRejectionError)) {
        logCustomerVpsError('pair provisioning pass interrupted; retaining durable progress', err, rowOwner, 'INFO');
        return 'pending';
      }
      const mapped = genericProviderError(err);
      if (serverIdForCompensation !== null) {
        try {
          await deps.hetzner.deleteServer(serverIdForCompensation);
        } catch (cleanupErr: unknown) {
          logCustomerVpsError('provision compensation delete failed', cleanupErr, rowOwner, 'INFO');
          await queueProviderDeletion({
            providerServerId: serverIdForCompensation,
            reason: 'provision_compensation',
            machineId: row.machineId,
            handle: row.handle,
            err: cleanupErr,
          });
        }
      }
      if (adoptedExistingServer) {
        logCustomerVpsError(`adopted provisioning server persistence failed machineId=${row.machineId}`, err, rowOwner);
      }
      const failedAt = now().toISOString();
      try {
        await runInPlatformTransaction(deps.db, async (trx) => {
          if (pair && err instanceof DefinitiveProviderRejectionError) await clearRejectedPairCreateIntent(trx, job, failedAt);
          await updateUserMachine(trx, row.machineId, {
            status: 'failed',
            failureCode: toFailureCode(err),
            failureAt: failedAt,
          });
          const latestJob = await getProvisioningJob(trx, job.jobId);
          if (latestJob?.snapshotLeaseId) {
            await releaseGoldenSnapshotLeaseInTransaction(trx, latestJob.snapshotLeaseId, failedAt);
          }
          await failProvisioningJob(trx, job.jobId, failedAt, toFailureCode(err));
        });
      } catch (statusErr: unknown) {
        logCustomerVpsError('provision failure status update failed', statusErr, rowOwner);
      }
      if (propagateFailure) {
        logCustomerVpsError(`provisioning job failed machineId=${row.machineId}`, err, rowOwner);
        throw mapped;
      }
      logCustomerVpsError(`provisioning job failed machineId=${row.machineId}`, err, rowOwner);
      return 'failed';
    } finally {
      if (pair) await releasePairProvisioningPass(deps.db, job, now().toISOString());
    }
  }

  async function dispatchProvisioningJobs(): Promise<{ checked: number; completed: number; failed: number }> {
    const jobs = await listDispatchableProvisioningJobs(
      deps.db,
      now().toISOString(),
      deps.config.reconciliationBatchSize,
      { ordinaryOnly: !pair },
    );
    let completed = 0;
    let failed = 0;
    for (const job of jobs) {
      const result = await dispatchProvisioningJob(job.jobId, false);
      if (result === 'completed') completed += 1;
      if (result === 'failed') failed += 1;
    }
    return { checked: jobs.length, completed, failed };
  }

  async function dispatchProvisioningJobBestEffort(jobId: string): Promise<void> {
    try {
      await dispatchProvisioningJob(jobId, true);
    } catch (err: unknown) {
      const code = err instanceof Error ? (err as Error & { code?: unknown }).code : undefined;
      const message = err instanceof Error ? err.message : '';
      if (code !== '25P02' && !message.includes('current transaction is aborted')) {
        throw err;
      }
      logCustomerVpsError('durable provisioning job immediate dispatch unavailable', err);
    }
  }

  async function dispatchProvisioningJobForRequest(
    jobId: string,
    dispatch: NonNullable<ProvisionOptions['dispatch']>,
  ): Promise<void> {
    if (dispatch === 'wait') {
      await dispatchProvisioningJobBestEffort(jobId);
      return;
    }
    try {
      scheduleProvisioningDispatch(async () => {
        try {
          await dispatchProvisioningJobBestEffort(jobId);
        } catch (err: unknown) {
          logCustomerVpsError('detached provisioning job dispatch failed', err);
        }
      });
    } catch (err: unknown) {
      // The job is durable and the reconciliation worker will claim it even if
      // this best-effort low-latency kick cannot be scheduled in this process.
      logCustomerVpsError('detached provisioning job scheduling failed', err);
    }
  }

  return {
    dispatchProvisioningJob,
    dispatchProvisioningJobs,
    dispatchProvisioningJobBestEffort,
    dispatchProvisioningJobForRequest,
  };
}

export type CustomerVpsProvisioningDispatcher = ReturnType<typeof createCustomerVpsProvisioningDispatcher>;
