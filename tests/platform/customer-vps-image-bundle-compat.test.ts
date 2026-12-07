import { describe, expect, it, vi } from 'vitest';
import {
  getHostBundleRelease,
  promoteHostBundleChannel,
  upsertHostBundleRelease,
  type NewHostBundleRelease,
  type PlatformDB,
  getUserMachine,
} from '../../packages/platform/src/db.js';
import { getProvisioningJob } from '../../packages/platform/src/customer-vps-provisioning-jobs.js';
import { HostBundleReleaseConflictError } from '../../packages/platform/src/database/host-bundles.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { createTestConfig, useCustomerVpsFixture } from './customer-vps-service-test-helper.js';

// ENG-695: a host bundle that predates Ubuntu 26.04 support installs Ubuntu's
// PostgreSQL 18 client, which cannot restore into the VPS's PostgreSQL 16
// server. Provisioning must refuse such a pairing before any server exists.

function release(version: string, overrides: Partial<NewHostBundleRelease> = {}): NewHostBundleRelease {
  return {
    version,
    gitCommit: 'adb12c560b8e6253fd0047eb2375b379e7659cbe',
    gitRef: 'main',
    buildTime: '2026-12-01T11:58:42.274Z',
    bundleKey: `system-bundles/${version}/matrix-host-bundle.tar.gz`,
    checksumKey: `system-bundles/${version}/matrix-host-bundle.tar.gz.sha256`,
    sha256: 'a'.repeat(64),
    size: 1_257_725_742,
    createdAt: '2026-12-01T12:14:58.275Z',
    ...overrides,
  };
}

const BOTH_IMAGES = ['ubuntu-24.04', 'ubuntu-26.04'];
const UNAVAILABLE = { status: 409, code: 'invalid_state', publicMessage: 'Provisioning unavailable' };

describe('customer VPS base image and host bundle compatibility', () => {
  let db: PlatformDB;
  const { createService } = useCustomerVpsFixture(value => { db = value!; });

  describe('release capability metadata', () => {
    it('records releases registered without supported images as Ubuntu 24.04 only', async () => {
      const saved = await upsertHostBundleRelease(db, release('v2026.12.01-1'));
      expect(saved.supportedImages).toEqual(['ubuntu-24.04']);
      expect((await getHostBundleRelease(db, 'v2026.12.01-1'))?.supportedImages).toEqual(['ubuntu-24.04']);
    });

    it('records the declared supported images', async () => {
      const saved = await upsertHostBundleRelease(db, release('v2026.12.01-2', {
        supportedImages: ['ubuntu-26.04', 'ubuntu-24.04'],
      }));
      expect(saved.supportedImages).toEqual(BOTH_IMAGES);
    });

    it('keeps the recorded images when a retry omits them and rejects a changed declaration', async () => {
      await upsertHostBundleRelease(db, release('v2026.12.01-3', { supportedImages: BOTH_IMAGES }));

      await expect(upsertHostBundleRelease(db, release('v2026.12.01-3')))
        .resolves.toMatchObject({ supportedImages: BOTH_IMAGES });
      await expect(upsertHostBundleRelease(db, release('v2026.12.01-3', { supportedImages: BOTH_IMAGES })))
        .resolves.toMatchObject({ supportedImages: BOTH_IMAGES });
      await expect(upsertHostBundleRelease(db, release('v2026.12.01-3', { supportedImages: ['ubuntu-24.04'] })))
        .rejects.toBeInstanceOf(HostBundleReleaseConflictError);
      expect((await getHostBundleRelease(db, 'v2026.12.01-3'))?.supportedImages).toEqual(BOTH_IMAGES);
    });

    it('does not let a retry widen a release recorded as Ubuntu 24.04 only', async () => {
      await upsertHostBundleRelease(db, release('v2026.12.01-4'));
      await expect(upsertHostBundleRelease(db, release('v2026.12.01-4', { supportedImages: BOTH_IMAGES })))
        .rejects.toBeInstanceOf(HostBundleReleaseConflictError);
      expect((await getHostBundleRelease(db, 'v2026.12.01-4'))?.supportedImages).toEqual(['ubuntu-24.04']);
    });
  });

  describe('provisioning guard', () => {
    const ubuntu2604 = () => createTestConfig({ image: 'ubuntu-26.04' });

    it('rejects Ubuntu 26.04 when the stable channel points to a release without 26.04 support', async () => {
      await upsertHostBundleRelease(db, release('v2026.11.30-1'));
      await promoteHostBundleChannel(db, 'stable', 'v2026.11.30-1');
      const { service, hetzner } = createService({ config: ubuntu2604() });

      await expect(service.provision({ clerkUserId: 'user_123', handle: 'alice' }))
        .rejects.toMatchObject(UNAVAILABLE);
      expect(hetzner.createServer).not.toHaveBeenCalled();
    });

    it('provisions Ubuntu 26.04 when the stable release declares 26.04 support', async () => {
      await upsertHostBundleRelease(db, release('v2026.12.02-1', { supportedImages: BOTH_IMAGES }));
      await promoteHostBundleChannel(db, 'stable', 'v2026.12.02-1');
      const { service, hetzner } = createService({ config: ubuntu2604() });

      await service.provision({ clerkUserId: 'user_123', handle: 'alice' });
      expect(hetzner.createServer).toHaveBeenCalledTimes(1);
    });

    it('rejects Ubuntu 26.04 when no channel release exists to prove support', async () => {
      const { service, hetzner } = createService({ config: ubuntu2604() });

      await expect(service.provision({ clerkUserId: 'user_123', handle: 'alice' }))
        .rejects.toMatchObject(UNAVAILABLE);
      expect(hetzner.createServer).not.toHaveBeenCalled();
    });

    it('rejects Ubuntu 26.04 with a pinned bundle version that lacks 26.04 support', async () => {
      await upsertHostBundleRelease(db, release('v2026.11.30-2'));
      const { service, hetzner } = createService({
        config: createTestConfig({ image: 'ubuntu-26.04', imageVersion: 'v2026.11.30-2' }),
      });

      await expect(service.provision({ clerkUserId: 'user_123', handle: 'alice' }))
        .rejects.toMatchObject(UNAVAILABLE);
      expect(hetzner.createServer).not.toHaveBeenCalled();
    });

    it('rejects Ubuntu 26.04 for an operator preview bundle that lacks 26.04 support', async () => {
      const version = 'v2026.11.30-pr1-1-1-abcdef0';
      await upsertHostBundleRelease(db, release(version, { channel: 'none' }));
      const { service, hetzner } = createService({ config: ubuntu2604() });

      await expect(service.provisionPreview({
        clerkUserId: 'user_123', handle: 'pr-1', runtimeSlot: 'pr-1', bundleVersion: version,
      })).rejects.toMatchObject(UNAVAILABLE);
      expect(hetzner.createServer).not.toHaveBeenCalled();
    });

    it('keeps Ubuntu 24.04 provisioning unchanged for legacy releases and the missing-release fallback', async () => {
      const fallback = createService();
      await fallback.service.provision({ clerkUserId: 'user_123', handle: 'alice' });
      expect(fallback.hetzner.createServer).toHaveBeenCalledTimes(1);

      await upsertHostBundleRelease(db, release('v2026.11.30-3'));
      await promoteHostBundleChannel(db, 'stable', 'v2026.11.30-3');
      const pinned = createService({ machineIdFactory: () => 'f973bb98-2538-4f9f-a10d-1be5920a7bf7' });
      await pinned.service.provision({ clerkUserId: 'user_456', handle: 'bob' });
      expect(pinned.hetzner.createServer).toHaveBeenCalledTimes(1);
    });

    // A queued job keeps the bundle it resolved, but the server takes the
    // image configured when the job runs. Check that pair at create time.
    it('fails a queued job whose bundle lacks support for the image configured at dispatch', async () => {
      await upsertHostBundleRelease(db, release('v2026.11.30-5'));
      await promoteHostBundleChannel(db, 'stable', 'v2026.11.30-5');
      const queued = createService({ scheduleProvisioningDispatch: () => undefined });
      const provisioned = await queued.service.provision(
        { clerkUserId: 'user_123', handle: 'alice' }, { dispatch: 'detached' },
      );
      expect(queued.hetzner.createServer).not.toHaveBeenCalled();

      const restarted = createService({ config: ubuntu2604() });
      const result = await restarted.service.dispatchProvisioningJobs();
      expect(result).toMatchObject({ checked: 1, failed: 1 });
      expect(restarted.hetzner.createServer).not.toHaveBeenCalled();
      await expect(getUserMachine(db, provisioned.machineId)).resolves.toMatchObject({
        status: 'failed', failureCode: 'invalid_state',
      });
      const job = await db.executor.selectFrom('provisioning_jobs').select('job_id')
        .where('machine_id', '=', provisioned.machineId).executeTakeFirstOrThrow();
      await expect(getProvisioningJob(db, job.job_id)).resolves.toMatchObject({ status: 'failed' });
      await expect(restarted.service.dispatchProvisioningJobs()).resolves.toMatchObject({ checked: 0 });
    });

    it('still dispatches a queued legacy-bundle job on Ubuntu 24.04', async () => {
      await upsertHostBundleRelease(db, release('v2026.11.30-6'));
      await promoteHostBundleChannel(db, 'stable', 'v2026.11.30-6');
      const queued = createService({ scheduleProvisioningDispatch: () => undefined });
      await queued.service.provision({ clerkUserId: 'user_123', handle: 'alice' }, { dispatch: 'detached' });

      const restarted = createService();
      await expect(restarted.service.dispatchProvisioningJobs()).resolves.toMatchObject({ checked: 1, completed: 1 });
      expect(restarted.hetzner.createServer).toHaveBeenCalledTimes(1);
    });

    it('rejects an Ubuntu 26.04 recovery whose replacement bundle lacks 26.04 support', async () => {
      const original = createService();
      const provisioned = await original.service.provision({ clerkUserId: 'user_123', handle: 'alice' });
      await original.service.register('registration-token', {
        machineId: provisioned.machineId,
        hetznerServerId: 123456,
        publicIPv4: '203.0.113.10',
        imageVersion: 'matrix-os-host-2026.04.26-1',
      });
      await upsertHostBundleRelease(db, release('v2026.11.30-4'));
      await promoteHostBundleChannel(db, 'stable', 'v2026.11.30-4');

      const hetzner = createMockHetznerClient();
      const { service } = createService({
        config: ubuntu2604(),
        hetzner,
        systemStore: createMockCustomerVpsSystemStore({ hasDbLatest: vi.fn().mockResolvedValue(true) }),
        machineIdFactory: () => 'f973bb98-2538-4f9f-a10d-1be5920a7bf7',
      });
      await expect(service.recover({ clerkUserId: 'user_123' })).rejects.toMatchObject(UNAVAILABLE);
      expect(hetzner.createServer).not.toHaveBeenCalled();
      expect(hetzner.deleteServer).not.toHaveBeenCalled();
    });
  });
});
