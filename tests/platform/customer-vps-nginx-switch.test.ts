import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupTlsFixtures, createTlsHost, run, servedPin, type TlsHost } from './customer-vps-tls-identity-fixture.js';

/**
 * Switching nginx.service between apt's nginx and the bundled one (ENG-694).
 * Faults detected: a machine left without HTTPS by the new binary, a switch on
 * a machine that must keep apt nginx, and a configuration validated with a
 * binary that does not run. The real binary and handshakes are covered by the
 * smoke test in scripts/build-host-nginx.sh.
 */
const bin = resolve('distro/customer-vps/host-bin');
const source = 'opt/matrix/bin/matrix-nginx';
const bundled = 'usr/local/libexec/matrix-nginx/nginx';
const dropIn = 'etc/systemd/system/nginx.service.d/matrix-nginx.conf';
const fallbackUnit = 'etc/systemd/system/matrix-nginx-fallback.service';

afterEach(cleanupTlsFixtures);

const script = async (file: string, body: string) => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `#!/bin/bash\n${body}\n`);
  await chmod(file, 0o755);
};
const managedHost = async (options: Parameters<typeof createTlsHost>[0] = {}) => {
  const host = await createTlsHost({ certificate: { bits: 2048 }, ...options });
  await host.restart();
  await script(join(host.root, source), 'exit 0');
  return host;
};
const act = (host: TlsHost, action = 'update') => host.script(join(bin, 'matrix-nginx-switch'), action);
const runs = async (host: TlsHost, binary: string) => {
  expect((await readFile(join(host.root, 'proc/42/exe')).then(() => true))).toBe(true);
  expect((await run('readlink', [join(host.root, 'proc/42/exe')])).stdout.trim()).toBe(join(host.root, binary));
  // Fails when nothing answers.
  expect(await servedPin(host)).toBe(await host.diskPin());
};
const expectApt = async (host: TlsHost) => {
  await runs(host, 'usr/sbin/nginx');
  expect([bundled, dropIn, fallbackUnit].filter((file) => existsSync(join(host.root, file)))).toEqual([]);
};

describe('matrix-nginx-switch', () => {
  it('selects the bundled binary once, replaces it with a new one, and returns to apt when the bundle has none', async () => {
    const host = await managedHost();
    expect(await act(host)).toMatchObject({ status: 0 });
    await runs(host, bundled);
    host.nginx.commands.length = 0;
    expect((await act(host)).status).toBe(0);
    expect(host.nginx.commands).not.toContain('systemctl restart nginx');

    await script(join(host.root, source), '# next release\nexit 0');
    expect((await act(host)).status).toBe(0);
    expect(await readFile(join(host.root, bundled), 'utf8')).toContain('next release');
    await runs(host, bundled);

    await rm(join(host.root, source));
    expect((await act(host)).status).toBe(0);
    await expectApt(host);
  });

  it('leaves nginx untouched when the bundled binary rejects the configuration', async () => {
    const host = await managedHost();
    await script(join(host.root, source), 'exit 1');
    expect((await act(host)).status).toBe(1);
    expect(host.nginx.commands).not.toContain('systemctl restart nginx');
    await expectApt(host);
    expect(await readdir(join(host.root, dirname(bundled)))).toEqual([]);
  });

  it('returns to apt when the bundled binary does not start', async () => {
    const host = await managedHost();
    host.nginx.cannotStart = bundled;
    expect((await act(host)).status).toBe(1);
    await expectApt(host);
  });

  it('returns to apt when the bundled binary fails later, but not when apt rejects the configuration too', async () => {
    const host = await managedHost();
    await act(host);
    expect((await act(host, 'fallback')).status).toBe(0);
    await runs(host, bundled);

    host.nginx.cannotStart = bundled;
    host.nginx.configurationInvalid = true;
    await host.restart();
    expect(host.nginx.state).toBe('failed');
    expect((await act(host, 'fallback')).status).toBe(1);
    expect(existsSync(join(host.root, dropIn))).toBe(true);
    host.nginx.configurationInvalid = false;
    expect((await act(host, 'fallback')).status).toBe(0);
    await expectApt(host);
  });

  it('runs its fallback from a unit that no bundle rollback removes, on every nginx failure', async () => {
    const host = await managedHost();
    await act(host);
    expect(await readFile(join(host.root, dropIn), 'utf8')).toContain('\nOnFailure=matrix-nginx-fallback.service\n');
    const command = (await readFile(join(host.root, fallbackUnit), 'utf8')).match(/^ExecStart=\/usr\/bin\/python3 -I (\S+) fallback$/m)![1]!;
    expect(await readFile(join(host.root, command))).toEqual(await readFile(join(bin, 'matrix-nginx-switch')));
    expect(await readdir('distro/customer-vps/systemd')).not.toContain('matrix-nginx-fallback.service');
  });

  it.each([
    ['self-hosted', { env: 'MATRIX_SELF_HOSTED=1' }],
    ['a golden snapshot builder', { machineId: 'matrix-golden-validation' }],
  ])('keeps apt nginx on a machine that is %s', async (_name, options) => {
    const host = await managedHost(options);
    expect((await act(host)).status).toBe(0);
    expect(existsSync(join(host.root, 'usr/local/libexec'))).toBe(false);
    expect(host.nginx.commands).toEqual([]);
  });

  it('does not start an nginx that is off', async () => {
    const host = await createTlsHost({ certificate: { bits: 2048 } });
    await script(join(host.root, source), 'exit 0');
    expect((await act(host)).status).toBe(0);
    expect(host.nginx.state).toBe('inactive');
    expect(existsSync(join(host.root, dropIn))).toBe(false);
  });
});

describe('host update', () => {
  it('follows the bundle, continues when the switch fails, and never runs for a golden snapshot', async () => {
    const prerequisites = await readFile(join(bin, 'matrix-prepare-host-prerequisites'), 'utf8');
    const select = prerequisites.match(/^select_nginx\(\) \{[\s\S]*?^\}/m)![0];
    const host = await managedHost();
    await writeFile(join(host.root, 'opt/matrix/bin/matrix-nginx-switch'), 'import sys; print(sys.argv[1:]); sys.exit(1)');
    const result = await run('bash', ['-c', `set -euo pipefail\nroot="$1"; matrix_dir="$1/opt/matrix"\n${select}\nselect_nginx\necho continued`, 'bash', host.root]);
    expect(result).toMatchObject({ status: 0, stdout: `['update', '--root', '${host.root}']\ncontinued\n` });
    expect(prerequisites.match(/^if \[ "\$mode" = --certify-only \]; then\n[\s\S]*?^fi/m)?.[0]).not.toContain('select_nginx');
    expect(prerequisites.match(/^\s*select_nginx$/gm)).toHaveLength(2);
  });
});

describe('configuration checks use the binary that runs', () => {
  const site = 'server {\n  location /api/ {\n    proxy_pass http://127.0.0.1:4000;\n  }\n}\n';
  const callers: [string, (host: TlsHost) => Promise<{ status: number | null }>][] = [
    ['matrix-tls-identity', async (host) => {
      await rm(join(host.tls, 'cert.pem'));
      return host.helper('ensure');
    }],
    ['matrix-configure-sites-nginx', async (host) => {
      await mkdir(join(host.root, 'etc/nginx/sites-available'), { recursive: true });
      await writeFile(join(host.root, 'etc/nginx/sites-available/matrix'), site);
      return run('/usr/bin/python3', ['-I', join(bin, 'matrix-configure-sites-nginx'), '--root', host.root]);
    }],
    ['matrix-browser-runtime.py', (host) => run('/usr/bin/python3', ['-I', '-B', '-c',
      'import runpy, sys; runpy.run_path(sys.argv[1])["Runtime"](sys.argv[2], gid=0).test_nginx()', join(bin, 'matrix-browser-runtime.py'), host.root])],
  ];
  it.each(callers)('%s', async (_name, call) => {
    const host = await managedHost();
    await script(join(host.root, source), `echo "$*" >>"${host.root}/validated"; exit 0`);
    expect((await act(host)).status).toBe(0);
    await rm(join(host.root, 'validated'));
    host.nginx.commands.length = 0;
    expect((await call(host)).status).toBe(0);
    expect(await readFile(join(host.root, 'validated'), 'utf8')).toMatch(/^-t\b/);
    expect(host.nginx.commands.filter((command) => command.startsWith('nginx '))).toEqual([]);
  });
});
