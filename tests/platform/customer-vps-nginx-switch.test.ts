import { spawn } from 'node:child_process';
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
const pending = 'usr/local/libexec/matrix-nginx/return-to-apt';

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
  expect([bundled, dropIn, fallbackUnit, pending].filter((file) => existsSync(join(host.root, file)))).toEqual([]);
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

  it('keeps the bundled binary when the bundle has none and apt rejects the configuration', async () => {
    const host = await managedHost();
    await act(host);
    await rm(join(host.root, source));
    host.nginx.configurationInvalid = true;
    host.nginx.commands.length = 0;
    const kept = await act(host);
    expect(kept.status).toBe(1);
    expect(kept.stderr).toContain('apt nginx rejects this configuration');
    expect(host.nginx.commands).not.toContain('systemctl restart nginx');
    expect(existsSync(join(host.root, pending))).toBe(false);
    await runs(host, bundled);
    expect(existsSync(join(host.root, dropIn))).toBe(true);

    host.nginx.configurationInvalid = false;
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

  it('finishes a return to apt that was interrupted after the bundled binary was deselected', async () => {
    const host = await managedHost();
    await act(host);
    // Killed between removing the drop-in and restarting: still the bundled process.
    await writeFile(join(host.root, pending), '');
    await rm(join(host.root, dropIn));
    expect((await act(host, 'fallback')).status).toBe(0);
    await expectApt(host);
  });

  it('keeps the recovery state and schedules a retry when apt nginx does not start either', async () => {
    const host = await managedHost();
    await act(host);
    host.nginx.cannotStart = bundled;
    await host.restart();
    host.nginx.cannotStart = 'usr/sbin/nginx';
    expect((await act(host, 'fallback')).status).toBe(1);
    expect([pending, fallbackUnit, bundled].filter((file) => existsSync(join(host.root, file)))).toEqual([pending, fallbackUnit, bundled]);
    expect(host.nginx.commands).toContain('systemctl start --no-block matrix-nginx-fallback.service');

    host.nginx.cannotStart = '';
    expect((await act(host, 'update')).status).toBe(0);
    await runs(host, bundled);
    expect(existsSync(join(host.root, pending))).toBe(false);
  });

  it('restores the bundled binary a rollback brings back when apt rejects the configuration', async () => {
    const host = await managedHost();
    await act(host);
    host.nginx.configurationInvalid = true;
    // The candidate passes its test, then does not start; apt cannot serve this configuration.
    await script(join(host.root, source), '# candidate\nexit 0');
    host.nginx.cannotStart = bundled;
    expect((await act(host)).status).toBe(1);
    expect(existsSync(join(host.root, pending))).toBe(true);
    expect(host.nginx.state).toBe('failed');

    await script(join(host.root, source), '# restored\nexit 0');
    host.nginx.cannotStart = '';
    expect((await act(host, 'fallback')).status).not.toBe(0);
    expect((await act(host)).status).toBe(0);
    await runs(host, bundled);
    expect(await readFile(join(host.root, bundled), 'utf8')).toContain('restored');
    expect([pending, dropIn, fallbackUnit].filter((file) => existsSync(join(host.root, file)))).toEqual([dropIn, fallbackUnit]);
  });

  it('restores the bundled binary a rollback brings back when apt accepts the configuration but does not start', async () => {
    const host = await managedHost();
    await act(host);
    await script(join(host.root, source), '# candidate\nexit 0');
    host.nginx.cannotStart = [bundled, 'usr/sbin/nginx'];
    expect((await act(host)).status).toBe(1);
    expect(existsSync(join(host.root, pending))).toBe(true);

    await script(join(host.root, source), '# restored\nexit 0');
    host.nginx.cannotStart = 'usr/sbin/nginx';
    expect((await act(host)).status).toBe(0);
    await runs(host, bundled);
    expect(await readFile(join(host.root, bundled), 'utf8')).toContain('restored');
    expect(existsSync(join(host.root, pending))).toBe(false);
  });

  it('replaces a bundled binary that crashed later with the one a rollback brings back', async () => {
    const host = await managedHost();
    await script(join(host.root, source), '# candidate\nexit 0');
    await act(host);
    host.nginx.cannotStart = bundled;
    host.nginx.configurationInvalid = true;
    await host.restart();
    expect((await act(host, 'fallback')).status).toBe(1);
    expect(existsSync(join(host.root, pending))).toBe(false);

    await script(join(host.root, source), '# restored\nexit 0');
    host.nginx.cannotStart = '';
    expect((await act(host)).status).toBe(0);
    await runs(host, bundled);
    expect(await readFile(join(host.root, bundled), 'utf8')).toContain('restored');
  });

  it('waits for a running switch, and systemd retries a fallback that fails', async () => {
    const host = await managedHost();
    await act(host);
    host.nginx.cannotStart = bundled;
    await host.restart();
    host.nginx.cannotStart = '';
    const holder = spawn('/usr/bin/python3', ['-I', '-c',
      'import fcntl, os, sys, time; fd = os.open(sys.argv[1], os.O_RDONLY); fcntl.flock(fd, fcntl.LOCK_EX); print("held", flush=True); time.sleep(2)',
      join(host.root, dirname(bundled))]);
    await new Promise((done) => holder.stdout.once('data', done));
    const started = Date.now();
    expect((await act(host, 'fallback')).status).toBe(0);
    expect(Date.now() - started).toBeGreaterThan(1_000);
    await expectApt(host);

    await act(host);
    const unit = await readFile(join(host.root, fallbackUnit), 'utf8');
    expect(unit).toMatch(/^Restart=on-failure$/m);
    expect(unit).not.toContain('SuccessExitStatus');
  });

  it('brings the fallback of a machine an older release switched up to date without a restart', async () => {
    const host = await managedHost();
    await act(host);
    await writeFile(join(host.root, fallbackUnit), '[Service]\nType=oneshot\nSuccessExitStatus=75\n');
    host.nginx.commands.length = 0;
    expect((await act(host)).status).toBe(0);
    expect(await readFile(join(host.root, fallbackUnit), 'utf8')).toMatch(/^Restart=on-failure$/m);
    expect(host.nginx.commands).toEqual(['systemctl show --property=MainPID --value nginx', 'systemctl daemon-reload']);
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

  it('does not start a stopped nginx when the bundle no longer has one', async () => {
    const host = await managedHost();
    await act(host);
    await host.stop();
    await rm(join(host.root, source));
    host.nginx.commands.length = 0;
    expect((await act(host)).status).toBe(0);
    expect(host.nginx.state).toBe('inactive');
    expect(host.nginx.commands).not.toContain('systemctl restart nginx');
    expect(existsSync(join(host.root, dropIn))).toBe(true);
  });
});

describe('host update', () => {
  // Answers for each HTTPS probe, in order: 0 serves, 7 refuses. The last answer repeats.
  const selectNginx = async (switchExit: number, answers: number[]) => {
    const prerequisites = await readFile(join(bin, 'matrix-prepare-host-prerequisites'), 'utf8');
    const functions = ['nginx_serves_https', 'select_nginx']
      .map((name) => prerequisites.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]).join('\n');
    const host = await managedHost();
    const stubs = join(host.root, 'stubs');
    await mkdir(stubs, { recursive: true });
    await writeFile(join(host.root, 'opt/matrix/bin/matrix-nginx-switch'), `import sys; print(sys.argv[1:]); sys.exit(${switchExit})`);
    await writeFile(join(host.root, 'answers'), answers.join('\n') + '\n');
    await script(join(stubs, 'curl'), [
      `echo "$*" >>"${host.root}/probes"`,
      `answer=$(head -n 1 "${host.root}/answers")`,
      `[ "$(wc -l <"${host.root}/answers")" -gt 1 ] && sed -i 1d "${host.root}/answers"`,
      'exit "$answer"',
    ].join('\n'));
    await script(join(stubs, 'sleep'), 'exit 0');
    const result = await run('bash', ['-c', `set -euo pipefail\nroot="$1"; matrix_dir="$1/opt/matrix"\n${functions}\nstatus=0\nselect_nginx || status=$?\necho "status $status"`, 'bash', host.root],
      { ...process.env, PATH: `${stubs}:${process.env.PATH}` });
    const probes = (await readFile(join(host.root, 'probes'), 'utf8')).trim().split('\n');
    return { result, probes, root: host.root };
  };

  it('fails the update when the switch takes HTTPS away and it does not come back', async () => {
    const { result, probes, root } = await selectNginx(1, [0, 7]);
    expect(result.stdout).toBe(`['update', '--root', '${root}']\nstatus 1\n`);
    expect(result.stderr).toContain('nginx stopped serving HTTPS');
    expect(probes).toHaveLength(7);
    expect(probes[0]).toContain('https://127.0.0.1/health');
  });

  it('fails the update when the switch reports success but HTTPS is gone', async () => {
    expect((await selectNginx(0, [0, 7])).result.stdout).toMatch(/status 1\n$/);
  });

  it('continues when HTTPS comes back after a failed switch', async () => {
    const { result, probes } = await selectNginx(1, [0, 7, 7, 0]);
    expect(result.stdout).toMatch(/status 0\n$/);
    expect(probes).toHaveLength(4);
  });

  it('continues when nginx was not serving HTTPS before the switch', async () => {
    const { result, probes } = await selectNginx(1, [7]);
    expect(result.stdout).toMatch(/status 0\n$/);
    expect(probes).toHaveLength(1);
  });

  it('runs the support login before reporting the failure, and never runs for a golden snapshot', async () => {
    const prerequisites = await readFile(join(bin, 'matrix-prepare-host-prerequisites'), 'utf8');
    expect(prerequisites.match(/^if \[ "\$mode" = --certify-only \]; then\n[\s\S]*?^fi/m)?.[0]).not.toContain('select_nginx');
    const calls = prerequisites.match(/^( *)nginx_status=0\n\1select_nginx \|\| nginx_status=\$\?\n\1ensure_support_login\n\1exit "\$nginx_status"$/gm);
    expect(calls).toHaveLength(2);
    expect(prerequisites.match(/select_nginx/g)).toHaveLength(3);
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
