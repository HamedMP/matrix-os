import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod/v4';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { createCustomerVpsRoutes } from '../../packages/platform/src/customer-vps-routes.js';
import { HetznerRegisterRequestSchema, MetalRegisterRequestSchema } from '../../packages/platform/src/customer-vps-schema.js';
import { getUserMachine, insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import {
  cleanupTlsFixtures, createTlsHost, MACHINE_ID, run, servePlatform, TLS_IDENTITY_HELPER, type TlsHost,
} from './customer-vps-tls-identity-fixture.js';
import { useCustomerVpsFixture } from './customer-vps-service-test-helper.js';

/**
 * Registration reports the TLS key (ENG-694). Faults detected: a new bundle that
 * cannot register with a platform whose strict schema predates the field, and a
 * payload the real schema or registration transaction refuses.
 */
const BUNDLE_SHA = 'c'.repeat(64);
const IMAGE_VERSION = 'matrix-os-host-2026.12.03-1';
const metalEnv = { MATRIX_SERVER_PROVIDER: 'metal', MATRIX_SERVER_REF: MACHINE_ID };
afterEach(cleanupTlsFixtures);

async function register(host: TlsHost, platform: { origin: string; ca: string }, env: Record<string, string> = {}) {
  const bin = join(host.root, 'fake-bin');
  await mkdir(bin);
  const identity = join(host.root, 'matrix-tls-identity');
  // Only the local and metadata endpoints are stubbed; the platform call is a real HTTPS request.
  await writeFile(join(bin, 'curl'), `#!/bin/bash
case "$*" in
  *gateway-health*|*api/terminal/health*) exit 0 ;;
  *metadata/instance-id*) printf 163944713 ;;
  *metadata/public-ipv4*) printf 8.8.4.4 ;;
  *) exec /usr/bin/curl --cacert "${platform.ca}" "$@" ;;
esac
`);
  await writeFile(join(bin, 'sleep'), '#!/bin/bash\nexit 0\n');
  await writeFile(identity, `#!/bin/bash\nexec /usr/bin/python3 -I "${TLS_IDENTITY_HELPER}" "$@" --root "${host.root}"\n`);
  for (const file of [join(bin, 'curl'), join(bin, 'sleep'), identity]) await chmod(file, 0o755);
  return run('bash', [resolve('distro/customer-vps/host-bin/matrix-register-vps')], {
    ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, MATRIX_TLS_IDENTITY: identity,
    MATRIX_MACHINE_ID: MACHINE_ID, MATRIX_IMAGE_VERSION: IMAGE_VERSION, MATRIX_TARGET_BUNDLE_SHA256: BUNDLE_SHA,
    MATRIX_AUTH_TOKEN: 'test-auth-token', MATRIX_DEVELOPER_TOOLS: '', MATRIX_GATEWAY_HEALTH_URL: 'https://gateway-health.test/health',
    MATRIX_PLATFORM_REGISTER_URL: `${platform.origin}/vps/register`, MATRIX_REGISTRATION_TOKEN: 'registration-token',
    MATRIX_REGISTRATION_TOKEN_EXPIRES_AT: '2099-01-01T00:00:00.000Z', MATRIX_REGISTER_FLAG: join(host.root, 'register-complete'),
    MATRIX_REGISTER_LOCK: join(host.root, 'register.lock'), MATRIX_REGISTRATION_MAX_ATTEMPTS: '3', ...env,
  });
}

describe('registration with a TLS key', () => {
  let db: PlatformDB;
  const { createService } = useCustomerVpsFixture((value) => { db = value!; });

  it.each([['hetzner', {}], ['metal', metalEnv]])('stores the %s machine\'s key in the registration transaction', async (provider, env) => {
    if (provider === 'metal') {
      await createMetalHostsRepository(db.kysely).upsert({ id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443',
        ingressHost: 'host-a.metal.example.test', status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688 });
    }
    await insertUserMachine(db, {
      machineId: MACHINE_ID, clerkUserId: 'user_pinned', handle: 'pinned', runtimeSlot: 'primary', status: 'provisioning',
      ...(provider === 'metal'
        ? { substrate: 'metal', metalHostId: 'host-a', metalVmId: 'vm_0123456789abcdef01234567', privateAddress: '10.77.0.9' }
        : { hetznerServerId: 163944713, publicIPv4: '8.8.4.4' }),
      imageVersion: IMAGE_VERSION, targetBundleVersion: IMAGE_VERSION, targetBundleSha256: BUNDLE_SHA,
      registrationTokenHash: hashRegistrationToken('registration-token'), registrationTokenExpiresAt: '2099-01-01T00:00:00.000Z',
      provisionedAt: '2026-04-26T11:59:00.000Z',
    });
    const platform = await servePlatform(new Hono().route('/vps', createCustomerVpsRoutes({ service: createService().service, platformSecret: 'platform-secret' })));
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    const result = await register(host, platform, env);
    expect(result.status, result.stderr).toBe(0);
    expect(platform.requests.map((request) => request.status)).toEqual([200]);
    expect((await getUserMachine(db, MACHINE_ID))?.status).toBe('running');
    expect(await db.executor.selectFrom('user_machines').select('tls_spki_sha256').where('machine_id', '=', MACHINE_ID).execute())
      .toEqual([{ tls_spki_sha256: await host.diskPin() }]);
  });

  // The schemas as they were before tlsSpkiSha256 existed: strict, so the field is a 400.
  const olderSchema = z.union([
    HetznerRegisterRequestSchema.omit({ tlsSpkiSha256: true }).strict(), MetalRegisterRequestSchema.omit({ tlsSpkiSha256: true }).strict(),
  ]);
  const olderPlatform = () => servePlatform(new Hono().post('/vps/register', async (c) =>
    olderSchema.safeParse(await c.req.json()).success ? c.json({ status: 'running' }) : c.json({ error: 'Invalid request' }, 400)));

  it.each([['hetzner', {}], ['metal', metalEnv]])('still registers a %s machine with a platform older than the field', async (_provider, env) => {
    const platform = await olderPlatform();
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    const result = await register(host, platform, env);
    expect(result.status, result.stderr).toBe(0);
    expect(platform.requests.map((request) => request.status)).toEqual([400, 200]);
    expect(JSON.parse(platform.requests[0]!.body)).toEqual({ ...JSON.parse(platform.requests[1]!.body), tlsSpkiSha256: await host.diskPin() });
    expect(await readFile(join(host.root, 'register-complete'), 'utf8')).toBe('');
  });

  it('stops after one retry when the request itself is invalid', async () => {
    const platform = await olderPlatform();
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    expect((await register(host, platform, { MATRIX_MACHINE_ID: 'not-a-uuid' })).status).toBe(64);
    expect(platform.requests.map((request) => request.status)).toEqual([400, 400]);
  });

  it('registers without the field when the machine has no certificate', async () => {
    const platform = await olderPlatform();
    expect((await register(await createTlsHost(), platform)).status).toBe(0);
    expect(platform.requests.map((request) => request.status)).toEqual([200]);
  });
});
