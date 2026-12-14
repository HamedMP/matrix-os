import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createCustomerVpsService } from '../../packages/platform/src/customer-vps.js';
import { loadCustomerVpsConfig } from '../../packages/platform/src/customer-vps-config.js';
import { sealProvisioningPayload } from '../../packages/platform/src/customer-vps-provisioning-jobs.js';
import { SUPPORT_PUBLIC_KEY_FIXTURE } from './support-public-key-fixture.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

// A recovery that can never settle without an operator must reach the
// Guardian: these outcomes return 'pending' forever, so they log ERROR.
const PLATFORM_SECRET = 'platform-secret';
const MACHINE_ID = '9f05824c-8d0a-4d83-9cb4-b312d43ff112';
const SHA = 'a'.repeat(64);

let db: PlatformDB;
let writeSpy: MockInstance<typeof process.stdout.write>;

function recoveryLine(prefix: string): Record<string, unknown> {
  const lines = writeSpy.mock.calls
    .map(([chunk]) => String(chunk))
    .filter((text) => text.startsWith('{'))
    .map((text) => JSON.parse(text) as Record<string, unknown>)
    .filter((line) => line.event === 'customer_vps.error' && String(line.context).startsWith(prefix));
  expect(lines).toHaveLength(1);
  return lines[0];
}

function service(listServersByLabel = vi.fn().mockResolvedValue([])) {
  return createCustomerVpsService({
    db,
    config: loadCustomerVpsConfig({
      MATRIX_SUPPORT_SSH_PUBLIC_KEY: SUPPORT_PUBLIC_KEY_FIXTURE,
      PLATFORM_SECRET,
      HETZNER_API_TOKEN: 'provider-token',
      PLATFORM_PUBLIC_URL: 'https://api.matrix-os.com',
      CUSTOMER_VPS_IMAGE_VERSION: 'dev',
      S3_ACCESS_KEY_ID: 'r2-access-key',
      S3_SECRET_ACCESS_KEY: 'r2-secret-key',
      S3_ENDPOINT: 'https://r2.example',
      R2_BUCKET: 'matrixos-sync',
    }),
    hetzner: createMockHetznerClient({ listServersByLabel }),
    systemStore: createMockCustomerVpsSystemStore(),
    now: () => new Date('2026-07-12T01:00:00.000Z'),
  });
}

async function insertRecovering(recoveryEncryptedPayload: string): Promise<void> {
  await insertUserMachine(db, {
    machineId: MACHINE_ID, clerkUserId: 'user_recover', handle: 'rescue', status: 'recovering',
    provisionedAt: '2026-07-12T00:00:00.000Z', recoveryEncryptedPayload,
  });
}

beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await destroyTestPlatformDb(db);
});

describe('customer VPS recovery log severity', () => {
  it('logs an undecodable recovery intent as ERROR with the owner', async () => {
    await insertRecovering('not-a-sealed-payload');

    await service().reconcileProvisioning();

    expect(recoveryLine('recovery intent decode failed')).toMatchObject({
      severity: 'ERROR', clerkUserId: 'user_recover', handle: 'rescue', machineId: MACHINE_ID,
    });
  });

  it('logs ambiguous recovery create provenance as ERROR with the owner', async () => {
    await insertRecovering(sealProvisioningPayload({
      registrationToken: 'registration-token',
      postgresPassword: 'postgres-secret',
      recovery: {
        oldMachineId: 'old-machine', oldStatus: 'running', oldPublicIPv4: null, oldPublicIPv6: null,
        oldImageVersion: null, oldSourceSnapshotId: null, oldSourceBaseGeneration: null,
        oldTargetBundleVersion: null, oldTargetBundleSha256: null, oldServerType: null,
        oldRegistrationTokenHash: null, oldRegistrationTokenExpiresAt: null,
        oldProvisionedAt: '2026-07-01T00:00:00.000Z', oldLastSeenAt: null, oldFailureCode: null, oldFailureAt: null,
        imageSource: 'clean_image', targetBundleVersion: 'dev', targetBundleSha256: SHA,
        sourceSnapshotId: null, sourceBaseGeneration: null,
      },
    }, PLATFORM_SECRET));
    const labels = { machine_id: MACHINE_ID, clerk_user_id: 'user_recover', runtime_slot: 'primary', image_source: 'clean_image' };
    const listServersByLabel = vi.fn().mockResolvedValue([
      { id: 1, status: 'running', labels },
      { id: 2, status: 'running', labels },
    ]);

    await service(listServersByLabel).reconcileProvisioning();

    expect(listServersByLabel).toHaveBeenCalled();
    expect(recoveryLine('recovery create provenance ambiguous')).toMatchObject({
      severity: 'ERROR', clerkUserId: 'user_recover', handle: 'rescue', machineId: MACHINE_ID,
    });
  });
});
