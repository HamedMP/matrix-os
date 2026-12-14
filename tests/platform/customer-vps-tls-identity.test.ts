import { X509Certificate } from 'node:crypto';
import { readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { createCustomerVpsTlsRoutes } from '../../packages/platform/src/customer-vps-tls-routes.js';
import { loadCustomerVpsPins } from '../../packages/platform/src/database/user-machine-tls.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../packages/platform/src/platform-token.js';
import { cleanupTlsFixtures, createTlsHost, MACHINE_ID, pinOf, servedPin, servePlatform } from './customer-vps-tls-identity-fixture.js';
import { useCustomerVpsFixture } from './customer-vps-service-test-helper.js';

/**
 * The VPS side of TLS key pinning (ENG-694), with real openssl, curl and HTTPS
 * against the platform's own route. Faults detected: a key that changes without
 * an operator, a machine left unreachable by an interrupted rotation, a leaked
 * credential, and an update that fails because enrollment did.
 */
const secret = 'platform-secret-for-tls-identity-tests';
const identity = { handle: 'pinned', machineId: MACHINE_ID, runtimeSlot: 'primary' };
const token = buildPlatformSyncVerificationToken(identity, secret, 2);
const ip = '8.8.4.4';

afterEach(cleanupTlsFixtures);

describe('matrix-tls-identity on this machine', () => {
  it('creates an RSA-3072 key once and prints the hash the platform computes', async () => {
    const host = await createTlsHost();
    expect((await host.helper('ensure')).status).toBe(0);
    const certificate = new X509Certificate(await host.read('cert.pem'));
    expect(certificate.publicKey.asymmetricKeyDetails?.modulusLength).toBe(3072);
    expect((await stat(join(host.tls, 'key.pem'))).mode & 0o777).toBe(0o600);
    expect((await stat(host.tls)).mode & 0o777).toBe(0o750);
    const before = await host.read('key.pem');
    await host.helper('ensure');
    expect(await host.read('key.pem')).toEqual(before);
    expect((await host.helper('fingerprint')).stdout).toBe(`${pinOf(certificate.toString())}\n`);
    expect(await host.files()).toEqual(['cert.pem', 'key.pem']);
  });

  it('renews an expired certificate with the same RSA-2048 key and reloads nginx', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048, expired: true } });
    await host.restart();
    const [key, pin] = [await host.read('key.pem'), await servedPin(host)];
    expect(Date.parse((await host.servedCertificate()).validTo)).toBeLessThan(Date.now());
    expect((await host.helper('ensure')).status).toBe(0);
    expect(await host.read('key.pem')).toEqual(key);
    expect(await servedPin(host)).toBe(pin);
    expect(Date.parse((await host.servedCertificate()).validTo)).toBeGreaterThan(Date.now() + 80 * 86_400_000);
    expect(host.nginx.commands.filter((command) => !command.includes('is-active')).map((command) => command.split(' -p ')[0]))
      .toEqual(['nginx -t', 'systemctl reload nginx']);
    host.nginx.commands.length = 0;
    await host.helper('ensure');
    expect(host.nginx.commands).toEqual([]);
  });

  it('restores the previous certificate when nginx rejects its configuration', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048, expired: true } });
    await host.restart();
    const before = await host.read('cert.pem');
    host.nginx.configurationInvalid = true;
    expect((await host.helper('ensure')).status).toBe(1);
    expect(await host.read('cert.pem')).toEqual(before);
    expect(host.nginx.commands).not.toContain('systemctl reload nginx');
  });

  it.each(['failed', 'inactive'])('starts an nginx that is %s although the pair on disk is already repaired', async (state) => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    host.nginx.state = state;
    const files = [await host.read('cert.pem'), await host.read('key.pem')];
    expect((await host.helper('ensure')).status).toBe(0);
    expect(await servedPin(host)).toBe(await host.diskPin());
    expect([await host.read('cert.pem'), await host.read('key.pem')]).toEqual(files);
  });

  it('never starts nginx with a rejected configuration, or one an operator turned off, and still succeeds', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    host.nginx.state = 'failed';
    host.nginx.configurationInvalid = true;
    const result = await host.helper('ensure');
    expect(result).toMatchObject({ status: 0 });
    expect(result.stderr).toContain('not serving HTTPS');
    Object.assign(host.nginx, { configurationInvalid: false, enablement: 'masked', state: 'inactive' });
    expect((await host.helper('ensure')).status).toBe(0);
    expect(host.nginx.commands).not.toContain('systemctl start nginx');
  });

  it('repairs a half-replaced pair before nginx starts, without calling nginx or changing the key', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    const other = await createTlsHost({ certificate: { bits: 2048 } });
    const [key, pin] = [await host.read('key.pem'), await host.diskPin()];
    const interruptions = [() => rm(join(host.tls, 'cert.pem')), async () => writeFile(join(host.tls, 'cert.pem'), await other.read('cert.pem'))];
    for (const interrupt of interruptions) {
      await interrupt();
      expect((await host.helper('repair')).status).toBe(0);
      expect([await host.read('key.pem'), await host.diskPin()]).toEqual([key, pin]);
    }
    expect(host.nginx.commands).toEqual([]);
    const before = await host.read('cert.pem');
    await host.helper('repair');
    expect(await host.read('cert.pem')).toEqual(before);
    await rm(join(host.tls, 'key.pem'));
    expect((await host.helper('repair')).status).toBe(0);
    expect(await host.files()).toEqual(['cert.pem']);
  });

  it('refuses links and unreadable keys without touching them', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    const outside = join(host.root, 'outside.pem');
    await writeFile(outside, await host.read('cert.pem'));
    await rm(join(host.tls, 'cert.pem'));
    await symlink(outside, join(host.tls, 'cert.pem'));
    expect((await host.helper('ensure')).status).toBe(1);
    expect((await host.helper('fingerprint')).status).toBe(1);
    await rm(join(host.tls, 'key.pem'));
    await writeFile(join(host.tls, 'key.pem'), 'damaged');
    expect((await host.helper('ensure')).status).toBe(1);
    expect((await host.read('key.pem')).toString()).toBe('damaged');

    const linked = await createTlsHost();
    await symlink(host.tls, linked.tls);
    expect((await linked.helper('ensure')).status).toBe(1);
  });

  it('removes its own leftovers but never follows a planted link', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    await writeFile(join(host.tls, '.matrix-tls-stale'), 'half a key');
    await writeFile(join(host.root, 'owner-file'), 'keep');
    await symlink(join(host.root, 'owner-file'), join(host.tls, '.matrix-tls-link'));
    expect((await host.helper('ensure')).status).toBe(0);
    expect(await host.files()).toEqual(['.matrix-tls-link', 'cert.pem', 'key.pem']);
    expect(await readFile(join(host.root, 'owner-file'), 'utf8')).toBe('keep');
  });

  it.each([
    ['self-hosted', { env: 'MATRIX_SELF_HOSTED=1' }],
    ['not registered with a UUID', { machineId: 'matrix-golden-validation' }],
  ])('leaves a machine that is %s alone', async (_name, options) => {
    const host = await createTlsHost(options);
    for (const action of ['ensure', 'enroll', 'run', 'update']) expect((await host.helper(action)).status).toBe(0);
    expect((await host.helper('rotate')).status).toBe(64);
    expect(await readdir(join(host.root, 'opt/matrix'))).toEqual(['env']);
    expect(await readdir(join(host.root, 'etc/systemd/system'))).toEqual([]);
    expect(host.nginx.commands).toEqual([]);
  });
});

describe('matrix-tls-identity with the platform', () => {
  let db: PlatformDB;
  useCustomerVpsFixture((value) => { db = value!; });
  const platform = async (observe?: () => Promise<void>) => {
    await insertUserMachine(db, {
      ...identity, clerkUserId: 'user_pinned', status: 'running', publicIPv4: ip, runtimeTokenEpoch: 2, provisionedAt: '2026-12-01T00:00:00.000Z',
    });
    return servePlatform(new Hono().route('/vps', createCustomerVpsTlsRoutes({ db, platformSecret: secret })), observe);
  };

  it('enrolls the served key, again without change, and keeps the token out of every process', async () => {
    const exposed: string[] = [];
    const server = await platform(async () => {
      for (const pid of (await readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
        for (const source of ['cmdline', 'environ']) {
          try {
            if ((await readFile(`/proc/${pid}/${source}`, 'utf8')).includes(token)) exposed.push(`${pid}/${source}`);
          } catch (error: unknown) {
            // Other users' processes and processes that just exited are not readable.
            if (!['EACCES', 'ENOENT', 'ESRCH', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
          }
        }
      }
    });
    const host = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await host.restart();
    const results = [await host.helper('enroll'), await host.helper('run')];
    expect(results.map((result) => result.status)).toEqual([0, 0]);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([await servedPin(host)]);
    expect(exposed).toEqual([]);
    expect(results.map((result) => result.stdout + result.stderr).join()).not.toContain(token);
  });

  it('does not enroll a key nginx is not serving', async () => {
    const server = await platform();
    const host = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    expect((await host.helper('enroll')).status).toBe(0);
    await host.restart();
    const other = await createTlsHost({ certificate: { bits: 2048 } });
    await writeFile(join(host.tls, 'key.pem'), await other.read('key.pem'));
    await writeFile(join(host.tls, 'cert.pem'), await other.read('cert.pem'));
    expect((await host.helper('enroll')).status).toBe(1);
    expect(server.requests).toEqual([]);
  });

  it('never falls back to another credential', async () => {
    const server = await platform();
    for (const value of [undefined, 'not-a-token']) {
      const host = await createTlsHost({ ...server, token: value, certificate: { bits: 2048 } });
      await host.restart();
      expect((await host.helper('run')).status).toBe(0);
    }
    expect(server.requests).toEqual([]);
  });

  it('reports a platform that expects another key and leaves both sides unchanged', async () => {
    const server = await platform();
    const first = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await first.restart();
    await first.helper('enroll');
    const second = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await second.restart();
    expect((await second.helper('run')).status).toBe(1);
    expect((await second.helper('rotate')).status).toBe(1);
    expect(server.requests.at(-1)?.status).toBe(409);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([await servedPin(first)]);
    expect(await servedPin(second)).toBe(await second.diskPin());
  });

  it('retries a failing platform a bounded number of times, and an old platform not at all', async () => {
    const answers: Record<string, number> = { outage: 503, old: 404 };
    let mode = 'outage';
    const server = await servePlatform({ request: () => new Response('no', { status: answers[mode] }) });
    const host = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await host.restart();
    expect((await host.helper('enroll')).status).toBe(75);
    expect(server.requests).toHaveLength(3);
    mode = 'old';
    expect((await host.helper('enroll')).status).toBe(0);
    expect(server.requests).toHaveLength(4);
    await server.stop();
    expect((await host.helper('enroll')).status).toBe(75);
  }, 60_000);

  it('rotates to a new RSA-3072 key while both keys are accepted', async () => {
    const accepted: string[][] = [];
    const server = await platform(async () => { accepted.push(await loadCustomerVpsPins(db, ip)); });
    const host = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await host.restart();
    const old = await servedPin(host);
    expect((await host.helper('rotate')).status).toBe(0);
    const current = await servedPin(host);
    expect(current).not.toBe(old);
    expect(accepted).toEqual([[], [old], [old, current]]);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([current]);
    expect((await host.servedCertificate()).publicKey.asymmetricKeyDetails?.modulusLength).toBe(3072);
    expect(await host.files()).toEqual(['cert.pem', 'key.pem']);
  }, 60_000);

  it('keeps the old key and can resume when nginx rejects its configuration during rotation', async () => {
    const server = await platform();
    const host = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await host.restart();
    const old = await servedPin(host);
    host.nginx.configurationInvalid = true;
    expect((await host.helper('rotate')).status).toBe(1);
    expect([await servedPin(host), await host.diskPin()]).toEqual([old, old]);
    const pending = await loadCustomerVpsPins(db, ip);
    expect(pending).toHaveLength(2);
    host.nginx.configurationInvalid = false;
    expect((await host.helper('rotate')).status).toBe(0);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([pending[1]]);
  }, 60_000);

  // Kills the helper after its Nth replaced or removed file or finished command
  // (openssl, curl, nginx, systemctl).
  const killAfter = `
import importlib.machinery, importlib.util, os, signal, subprocess, sys
sys.dont_write_bytecode = True
helper, limit = sys.argv[1], int(sys.argv[2])
loader = importlib.machinery.SourceFileLoader("identity", helper)
module = importlib.util.module_from_spec(importlib.util.spec_from_loader("identity", loader))
loader.exec_module(module)
count = 0
def counted(function):
    def wrapper(*args, **kwargs):
        global count
        result = function(*args, **kwargs)
        count += 1
        if count == limit:
            os.kill(os.getpid(), signal.SIGKILL)
        return result
    return wrapper
os.replace, os.unlink = counted(os.replace), counted(os.unlink)
subprocess.run = counted(subprocess.run)
root, port = sys.argv[4], int(sys.argv[6])
sys.exit(module.main("rotate", module.Host(root, port)))
`;

  it('stays reachable and resumes with the same key after an interruption at every step', async () => {
    const server = await platform();
    const host = await createTlsHost({ ...server, token, certificate: { bits: 2048 } });
    await host.restart();
    let interruptions = 0;
    for (let step = 1; ; step += 1) {
      const result = await host.python(killAfter, [String(step)]);
      if (result.status === 0) break;
      expect(result.signal, result.stderr).toBe('SIGKILL');
      interruptions += 1;
      const saved = (await host.files()).includes('next-key.pem') ? await host.read('next-key.pem') : undefined;
      // Enrollment may not have happened yet; from then on the served key must be accepted.
      const pins = await loadCustomerVpsPins(db, ip);
      if (pins.length > 0) expect(pins, `served key after step ${step}`).toContain(await servedPin(host));
      else expect(step, 'only the first run starts before enrollment').toBe(1);

      // The machine may reboot before anyone resumes; the unit ordered before nginx repairs a half-written pair.
      expect((await host.helper('repair')).status, `repair after step ${step}`).toBe(0);
      await host.restart();
      expect(host.nginx.state).toBe('active');
      if (pins.length > 0) expect(pins, `rebooted key after step ${step}`).toContain(await servedPin(host));

      const resumed = await host.helper('rotate');
      expect(resumed.status, `${step}: ${resumed.stderr}`).toBe(0);
      const current = await servedPin(host);
      expect(await loadCustomerVpsPins(db, ip)).toEqual([current]);
      expect(await host.files()).toEqual(['cert.pem', 'key.pem']);
      if (saved) expect(await host.read('key.pem')).toEqual(saved);
    }
    expect(interruptions).toBeGreaterThanOrEqual(15);
  }, 300_000);
});
