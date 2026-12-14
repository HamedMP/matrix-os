import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { insertProvisioningJob, type NewProvisioningJob } from '../../packages/platform/src/customer-vps-provisioning-jobs.js';
import { createCustomerVpsRoutes } from '../../packages/platform/src/customer-vps-routes.js';
import { createCustomerVpsService } from '../../packages/platform/src/customer-vps.js';
import { loadCustomerVpsConfig } from '../../packages/platform/src/customer-vps-config.js';
import { CustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { SUPPORT_PUBLIC_KEY_FIXTURE } from './support-public-key-fixture.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

// Drives the real provisioning dispatcher so a call site that stops passing the
// row owner, or grades a self-healing outcome as a failure, is caught.
const PLATFORM_SECRET = 'platform-secret';
const RAW = 'hetzner said sk_live_leak';

let db: PlatformDB;
let writeSpy: MockInstance<typeof process.stdout.write>;

function dispatcherLines(): Array<Record<string, unknown>> {
  return writeSpy.mock.calls
    .map(([chunk]) => String(chunk))
    .filter((text) => text.startsWith('{'))
    .map((text) => JSON.parse(text) as Record<string, unknown>)
    .filter((line) => line.event === 'customer_vps.error')
    // Host-bundle channel resolution is global config, not this owner's job.
    .filter((line) => !String(line.context).startsWith('host bundle'));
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

async function provisionThenDispatch(createServer: () => Promise<never>): Promise<void> {
  let currentTime = new Date('2026-07-12T01:00:00.000Z');
  const service = createCustomerVpsService({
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
    hetzner: createMockHetznerClient({ createServer: vi.fn(createServer) }),
    systemStore: createMockCustomerVpsSystemStore(),
    machineIdFactory: () => '9f05824c-8d0a-4d83-9cb4-b312d43ff112',
    provisioningJobIdFactory: () => '721c3ef8-23f6-47e4-a890-6f6dc14759d1',
    tokenFactory: () => ({
      token: 'registration-token', hash: hashRegistrationToken('registration-token'), expiresAt: '2099-01-01T00:00:00.000Z',
    }),
    postgresPasswordFactory: () => 'postgres-secret',
    enqueueProvisioningJob: async (transaction: PlatformDB, job: NewProvisioningJob) => {
      await insertProvisioningJob(transaction, { ...job, availableAt: '2026-07-12T01:01:00.000Z' });
    },
    now: () => currentTime,
  });
  const app = new Hono();
  app.route('/vps', createCustomerVpsRoutes({ service, platformSecret: PLATFORM_SECRET }));
  const accepted = await app.request('/vps/preview/provision', {
    method: 'POST',
    headers: { authorization: `Bearer ${PLATFORM_SECRET}`, 'content-type': 'application/json' },
    body: JSON.stringify({ clerkUserId: 'user_preview', handle: 'pr-919', runtimeSlot: 'pr-919' }),
  });
  expect(accepted.status).toBe(202);
  currentTime = new Date('2026-07-12T01:02:00.000Z');
  await service.dispatchProvisioningJobs();
}

describe('customer VPS provisioning log attribution', () => {
  it('logs an ambiguous provider create as INFO with the row owner', async () => {
    await provisionThenDispatch(async () => { throw new Error(RAW); });

    const lines = dispatcherLines();
    expect(lines).toEqual([expect.objectContaining({
      severity: 'INFO', clerkUserId: 'user_preview', handle: 'pr-919',
      context: 'provision create outcome is ambiguous; awaiting exact-label reconciliation',
    })]);
    expect(JSON.stringify(lines)).not.toContain('sk_live_leak');
  });

  it('logs a terminal provisioning failure as ERROR with the row owner', async () => {
    await provisionThenDispatch(async () => {
      throw new CustomerVpsError(409, 'quota_exceeded', RAW);
    });

    const failed = dispatcherLines().filter((line) => String(line.context).startsWith('provisioning job failed'));
    expect(failed).toEqual([expect.objectContaining({
      severity: 'ERROR', clerkUserId: 'user_preview', handle: 'pr-919', errorCode: 'quota_exceeded',
    })]);
    expect(dispatcherLines().every((line) => line.clerkUserId === 'user_preview')).toBe(true);
    expect(JSON.stringify(dispatcherLines())).not.toContain('sk_live_leak');
  });
});
