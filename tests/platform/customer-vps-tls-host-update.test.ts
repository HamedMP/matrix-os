import { chmod, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTlsFixtures, createTlsHost, pinOf, run, servedPin, temporaryRoot, TLS_IDENTITY_HELPER } from './customer-vps-tls-identity-fixture.js';

/**
 * How the TLS identity reaches a machine (ENG-694): host updates, rollback and
 * golden snapshots. Faults detected: an update that fails or waits because of
 * TLS work, a timer that outlives a rollback, and a key baked into a snapshot.
 */
const bin = 'distro/customer-vps/host-bin';
const units = ['matrix-tls-identity.service', 'matrix-tls-identity.timer', 'matrix-tls-repair.service'];
const shellFunction = (source: string, name: string) => {
  const text = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0];
  if (!text) throw new Error(`${name} is missing`);
  return text;
};
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill('SIGTERM');
    if (child.exitCode === null) await new Promise((done) => child.once('exit', done));
  }
  await cleanupTlsFixtures();
});

describe('host update', () => {
  const prepare = async (root: string) => {
    const source = await readFile(`${bin}/matrix-prepare-host-prerequisites`, 'utf8');
    return run('bash', ['-c', `set -euo pipefail\nroot="$1"; matrix_dir="$1/opt/matrix"\n${shellFunction(source, 'update_tls_identity')}\nupdate_tls_identity\necho continued`, 'bash', root]);
  };
  const installHelper = async (root: string) => {
    await mkdir(join(root, 'opt/matrix/bin'));
    await copyFile(TLS_IDENTITY_HELPER, join(root, 'opt/matrix/bin/matrix-tls-identity'));
  };

  it('renews an expired certificate, installs the timer and contacts no one', async () => {
    const host = await createTlsHost({ origin: 'https://127.0.0.1:1', token: 'a'.repeat(64), certificate: { bits: 2048, expired: true } });
    await host.restart();
    await installHelper(host.root);
    const pin = await servedPin(host);
    const result = await prepare(host.root);
    expect(result).toMatchObject({ status: 0, stdout: 'continued\n' });
    expect(result.stderr).not.toContain('enroll');
    expect(await servedPin(host)).toBe(pin);
    expect(Date.parse((await host.servedCertificate()).validTo)).toBeGreaterThan(Date.now());
    for (const unit of units) {
      // The shipped copy is what updaters record for rollback, so both must be the same unit.
      expect(await readFile(join(host.root, 'etc/systemd/system', unit), 'utf8')).toBe(await readFile(`distro/customer-vps/systemd/${unit}`, 'utf8'));
    }
    expect(await readFile(join(host.root, 'usr/local/libexec/matrix-tls-identity'))).toEqual(await readFile(TLS_IDENTITY_HELPER));
    expect(host.nginx.commands.slice(-3)).toEqual(['systemctl daemon-reload', 'systemctl enable matrix-tls-identity.timer matrix-tls-repair.service', 'systemctl restart matrix-tls-identity.timer']);
  });

  it('orders the pair repair before nginx without letting it stop nginx from starting', async () => {
    const unit = await readFile('distro/customer-vps/systemd/matrix-tls-repair.service', 'utf8');
    // Wants (not Requires) plus Before: nginx waits for a bounded repair and starts whatever its result.
    expect(unit).toContain('\nBefore=nginx.service\n');
    expect(unit).toContain('\nWantedBy=nginx.service\n');
    expect(unit).not.toMatch(/Requires|RequiredBy|BindsTo|RemainAfterExit/);
    expect(Number(unit.match(/^TimeoutStartSec=(\d+)$/m)?.[1])).toBeLessThanOrEqual(30);
  });

  it('continues, with the timer installed, when the TLS check fails', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    await writeFile(join(host.tls, 'key.pem'), 'damaged');
    await installHelper(host.root);
    expect(await prepare(host.root)).toMatchObject({ status: 0, stdout: 'continued\n' });
    expect(await readdir(join(host.root, 'etc/systemd/system'))).toEqual(units);
  });

  it('is removed by the updater when the update that added it rolls back', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    const agent = await readFile(`${bin}/matrix-sync-agent`, 'utf8');
    const fake = join(host.root, 'fake-bin');
    await mkdir(fake);
    await writeFile(join(fake, 'sudo'), '#!/bin/bash\nexec "$@"\n');
    await writeFile(join(fake, 'systemctl'), `#!/bin/bash
echo "$*" >>"${host.root}/systemctl.log"
[ -f "${host.root}/etc/systemd/system/$2" ] || { [ "$1" != is-enabled ] || echo not-found; [ "$1" != is-active ] || echo inactive; exit 4; }
case "$1 $2" in "is-active "*timer) echo active ;; "is-enabled "*timer) echo enabled ;; is-active*) echo inactive ;; is-enabled*) echo static ;; esac
`);
    for (const name of ['sudo', 'systemctl']) await chmod(join(fake, name), 0o755);
    const functions = ['record_update_payload_directory', 'record_update_file', 'restore_update_file', 'restore_regular_file_atomic',
      'update_payload_name_was_added', 'stop_candidate_touched_system_units', 'restore_update_payload_directory'];
    const update = (body: string) => run('bash', ['-c', [
      'set -euo pipefail', 'log() { echo "$*" >&2; }', 'root="$1"', 'UPDATE_TRANSACTION_DIR="$root/transaction"', 'mkdir -p "$UPDATE_TRANSACTION_DIR"',
      ...functions.map((name) => shellFunction(agent, name)), body].join('\n'), 'bash', host.root], { ...process.env, PATH: `${fake}:${process.env.PATH}` });

    const recorded = await update(`: >"$UPDATE_TRANSACTION_DIR/systemd.enablement"
record_update_payload_directory "${join(process.cwd(), 'distro/customer-vps/systemd')}" "$root/etc/systemd/system" systemd
record_update_file "$root/usr/local/libexec/matrix-tls-identity" tls-identity-helper`);
    expect(recorded.status, recorded.stderr).toBe(0);
    expect((await host.helper('update')).status).toBe(0);
    expect(await readdir(join(host.root, 'etc/systemd/system'))).toEqual(units);
    const restored = await update(`stop_candidate_touched_system_units
restore_update_payload_directory "$root/etc/systemd/system" systemd
restore_update_file "$root/usr/local/libexec/matrix-tls-identity" tls-identity-helper`);
    expect(restored.status, restored.stderr).toBe(0);
    expect(await readdir(join(host.root, 'etc/systemd/system'))).toEqual([]);
    expect(await readdir(join(host.root, 'usr/local/libexec'))).toEqual([]);
    const log = await readFile(join(host.root, 'systemctl.log'), 'utf8');
    expect(log).toContain('stop matrix-tls-identity.timer\n');
    expect(log).toContain('disable matrix-tls-identity.timer\n');
    // The key is machine identity, not release content.
    expect(await host.files()).toEqual(['cert.pem', 'key.pem']);
    for (const operation of ['record', 'restore']) {
      expect(agent).toContain(`${operation}_update_file /usr/local/libexec/matrix-tls-identity tls-identity-helper || return 1`);
    }
  });

  (existsSync('/usr/sbin/nginx') ? it : it.skip)('renews behind the real nginx', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048, expired: true } });
    await host.restart();
    const pin = await servedPin(host);
    const port = Number((await run('/usr/bin/python3', ['-c', 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])'])).stdout);
    await writeFile(join(host.root, 'etc/nginx/nginx.conf'), `pid ${host.root}/nginx.pid; error_log ${host.root}/error.log; events { worker_connections 32; }
http { access_log off; client_body_temp_path ${host.root}/body; proxy_temp_path ${host.root}/proxy; fastcgi_temp_path ${host.root}/fastcgi;
 uwsgi_temp_path ${host.root}/uwsgi; scgi_temp_path ${host.root}/scgi;
 server { listen 127.0.0.1:${port} ssl; ssl_certificate ${host.tls}/cert.pem; ssl_certificate_key ${host.tls}/key.pem; location / { return 204; } } }`);
    await writeFile(join(host.root, 'usr/sbin/nginx'), '#!/bin/bash\nexec /usr/sbin/nginx "$@"\n');
    await writeFile(join(host.root, 'usr/bin/systemctl'), `#!/bin/bash\ncase "$1" in is-active) echo active ;; reload) kill -HUP "$(cat "${host.root}/nginx.pid")" ;; esac\n`);
    children.push(spawn('/usr/sbin/nginx', ['-p', host.root, '-c', join(host.root, 'etc/nginx/nginx.conf'), '-g', 'daemon off;'], { stdio: 'ignore' }));
    await expect.poll(() => existsSync(join(host.root, 'nginx.pid')), { timeout: 5_000 }).toBe(true);
    const result = await run('/usr/bin/python3', ['-I', TLS_IDENTITY_HELPER, 'ensure', '--root', host.root, '--https-port', String(port)]);
    expect(result.status, result.stderr).toBe(0);
    const served = async () => (await run('bash', ['-c', `openssl s_client -connect 127.0.0.1:${port} </dev/null 2>/dev/null | openssl x509`])).stdout;
    await expect.poll(async () => (await served()) === (await readFile(join(host.tls, 'cert.pem'), 'utf8')), { timeout: 10_000 }).toBe(true);
    expect(pinOf(await served())).toBe(pin);
  }, 30_000);
});

describe('golden snapshots', () => {
  const privateKeys = async (root: string) => (await run('grep', ['-rlE', 'PRIVATE KEY|half a key', root])).stdout;

  it('creates no key or timer on a snapshot builder', async () => {
    const host = await createTlsHost();
    await mkdir(join(host.root, 'etc/matrix'));
    await writeFile(join(host.root, 'etc/matrix/golden-snapshot-builder'), '1');
    expect((await host.helper('update')).status).toBe(0);
    expect(existsSync(host.tls)).toBe(false);
    expect(await readdir(join(host.root, 'etc/systemd/system'))).toEqual([]);
    const prerequisites = await readFile(`${bin}/matrix-prepare-host-prerequisites`, 'utf8');
    expect(prerequisites.match(/^if \[ "\$mode" = --certify-only \]; then\n[\s\S]*?^fi/m)?.[0]).not.toContain('update_tls_identity');
  });

  it('keeps every key file the helper can write out of a sanitized image, and validation rejects a baked one', async () => {
    const host = await createTlsHost();
    expect((await host.helper('update')).status).toBe(0);
    await copyFile(join(host.tls, 'key.pem'), join(host.tls, 'next-key.pem'));
    await writeFile(join(host.tls, '.matrix-tls-interrupted'), 'half a key');
    expect((await privateKeys(host.root)).trim().split('\n')).toHaveLength(3);
    await mkdir(join(host.root, 'etc/matrix'));
    await writeFile(join(host.root, 'etc/matrix/golden-snapshot-builder'), '1');

    const validation = await readFile(`${bin}/matrix-golden-snapshot-validate`, 'utf8');
    const forbidden = validation.match(/^for forbidden in \\\n[\s\S]*?^done/m)![0].replace(/^ {2}\//gm, `  ${host.root}/`);
    const validate = async () => (await run('bash', ['-c', `forbidden_state_absent=true\n${forbidden}\necho $forbidden_state_absent`])).stdout.trim();
    expect(await validate()).toBe('false');

    const sanitized = await run('bash', [`${bin}/matrix-golden-snapshot-sanitize`], { ...process.env, MATRIX_GOLDEN_SNAPSHOT_ROOT: host.root });
    expect(sanitized.status, sanitized.stderr).toBe(0);
    expect(existsSync(host.tls)).toBe(false);
    expect(await privateKeys(host.root)).toBe('');
    expect(await validate()).toBe('true');
    const evidence = await readFile(join(host.root, 'var/lib/matrix/golden-snapshot-sanitized'), 'utf8');
    expect(evidence).toContain('clean:/opt/matrix/tls\n');
    expect(validation.match(/^required_clean_evidence=\([\s\S]*?^\)/m)?.[0]).toContain('\n  /opt/matrix/tls\n');
  });
});

describe('first boot', () => {
  it('drops a baked key first, keeps the key the helper made, and creates one for older bundles', async () => {
    const root = await temporaryRoot();
    const cloudInit = parse((await readFile('distro/customer-vps/cloud-init.yaml', 'utf8')).replace(/\{\{[^}]*\}\}/g, 'value')) as { runcmd: string[] };
    expect(cloudInit.runcmd[0]).toContain('rm -rf /var/lib/matrix/golden-snapshot-sanitized /opt/matrix/tls\n');
    const script = cloudInit.runcmd.join('\n');
    const fallback = script.match(/^\[ -s \/opt\/matrix\/tls\/cert\.pem \] \|\| openssl req .*$/m)![0].replaceAll('/opt/matrix/tls', root);
    expect((await run('bash', ['-ec', fallback])).status).toBe(0);
    const [key, cert] = [await readFile(join(root, 'key.pem')), await readFile(join(root, 'cert.pem'))];
    expect((await stat(join(root, 'key.pem'))).mode & 0o777).toBe(0o600);
    expect((await run('bash', ['-ec', fallback])).status).toBe(0);
    expect([await readFile(join(root, 'key.pem')), await readFile(join(root, 'cert.pem'))]).toEqual([key, cert]);
  });
  it('waits after an update instead of enrolling while nginx restarts', async () => {
    // OnBootSec has already passed on a machine that has been up for a while, so
    // restarting a timer that has it fires at once (seen on a real updated VM).
    for (const path of ['distro/customer-vps/systemd/matrix-tls-identity.timer', 'distro/customer-vps/host-bin/matrix-tls-identity']) {
      const text = await readFile(path, 'utf8');
      expect(text, path).toContain('OnActiveSec=5min');
      expect(text, path).not.toMatch(/^OnBootSec=/m);
    }
  });
});
