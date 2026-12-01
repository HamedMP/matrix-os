import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const unitName = 'matrix-free-upgrade-fence.service';
const unitPath = `distro/customer-vps/systemd/${unitName}`;

it.runIf(process.platform === 'linux')('makes restoring the read-only fence a boot prerequisite while the marker exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'matrix-upgrade-boot-fence-'));
  try {
    const unitDirectory = join(root, 'etc/systemd/system');
    await mkdir(unitDirectory, { recursive: true });
    await copyFile(unitPath, join(unitDirectory, unitName));
    await run('systemd-analyze', ['verify', '--recursive-errors=no', unitPath], { timeout: 5000 });
    await run('systemctl', ['--root', root, 'enable', unitName], { timeout: 5000 });
    expect(await readlink(join(unitDirectory, 'sysinit.target.requires', unitName))).toBe(`/etc/systemd/system/${unitName}`);

    const unit = await readFile(unitPath, 'utf8');
    expect(unit).toContain('Before=sysinit.target');
    expect(unit).toContain('ExecStart=/usr/bin/mount -o bind,ro /home/matrix/home /home/matrix/home');
    const condition = unit.split('\n').find(line => line.startsWith('ConditionPathExists='));
    expect(condition).toBe('ConditionPathExists=/opt/matrix/free-upgrade-fence');
    const marker = join(root, 'free-upgrade-fence');
    const evaluate = () => run('systemd-analyze', ['condition', `ConditionPathExists=${marker}`], { timeout: 5000 });
    await expect(evaluate()).rejects.toMatchObject({ code: 1 });
    await writeFile(marker, 'upgrade in progress');
    await expect(evaluate()).resolves.toBeDefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'linux')('starts the control gateway and shell without changing fenced owner storage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'matrix-upgrade-fenced-gateway-'));
  try {
    const matrix = join(root, 'matrix');
    await mkdir(join(matrix, 'env'), { recursive: true });
    await mkdir(join(matrix, 'app/shell'), { recursive: true });
    await mkdir(join(matrix, 'bin'));
    await writeFile(join(matrix, 'env/host.env'), 'MATRIX_CLERK_USER_ID=fixture-owner\nMATRIX_NODE_BIN=/usr/bin/echo\n');
    await writeFile(join(matrix, 'free-upgrade-fence'), 'upgrade in progress');
    await writeFile(join(matrix, 'bin/matrix-owner-env'), [
      'matrix_export_owner_env() { :; }',
      'matrix_reconcile_owner_home() { echo "owner home changed"; }',
    ].join('\n'));
    const launch = async (component: 'gateway' | 'shell') => {
      const launcher = join(root, `launch-${component}`);
      const script = await readFile(`distro/customer-vps/host-bin/matrix-${component}`, 'utf8');
      await writeFile(launcher, script.replaceAll('/opt/matrix', matrix));
      const { stdout } = await run('bash', [launcher], { timeout: 5000 });
      return stdout.trim();
    };

    await expect(launch('gateway')).resolves.toBe(`--import=tsx ${matrix}/app/packages/gateway/dist/free-upgrade/staged.js`);
    await expect(launch('shell')).resolves.toBe(`${matrix}/app/node_modules/next/dist/bin/next start -p 3000 -H 127.0.0.1`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.runIf(process.platform === 'linux')('retries source recovery after reboot without a transient timer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'matrix-upgrade-recover-'));
  try {
    const matrix = join(root, 'matrix');
    const helpers = join(root, 'helpers');
    const gateway = join(matrix, 'app/packages/gateway/dist/free-upgrade');
    const node = join(matrix, 'runtime/node/bin');
    for (const dir of [join(matrix, 'env'), helpers, gateway, node]) await mkdir(dir, { recursive: true });
    await writeFile(join(gateway, 'worker.js'), '');
    await symlink('/usr/bin/true', join(node, 'node'));
    await writeFile(join(matrix, 'env/postgres.env'), 'POSTGRES_PASSWORD=fixture\n');
    const upgradeId = '39bb4a88-bd78-4b9f-8011-b6f73dbdf21c';
    const fence = join(matrix, 'free-upgrade-fence');
    await writeFile(fence, upgradeId);
    await writeFile(join(root, 'restart-fails-once'), '');
    const shims = {
      install: 'if [[ $1 == -d ]]; then mkdir -p "${@: -1}"; else touch "${@: -1}"; fi',
      psql: 'exit 0',
      mountpoint: 'exit 0',
      umount: 'exit 0',
      runuser: 'shift 3; exec "$@"',
      systemctl: [
        'case "$1" in',
        '  is-active) exit 3 ;;',
        '  stop) exit 5 ;;',
        '  restart)',
        '    printf "%s\\n" "$*" >> "$UPGRADE_FIXTURE_ROOT/gateway-restarts"',
        '    if [[ -f $UPGRADE_FIXTURE_ROOT/restart-fails-once ]]; then',
        '      rm -- "$UPGRADE_FIXTURE_ROOT/restart-fails-once"; exit 4',
        '    fi ;;',
        'esac',
      ].join('\n'),
    };
    for (const [command, body] of Object.entries(shims)) {
      await writeFile(join(helpers, command), `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, { mode: 0o700 });
    }

    const hostControl = join(root, 'host-control');
    const script = await readFile('distro/customer-vps/host-bin/matrix-free-upgrade-host', 'utf8');
    await writeFile(hostControl, script.replace('[[ $EUID = 0 && $id =~', '[[ $id =~')
      .replaceAll('/opt/matrix', matrix).replaceAll('/var/lib/matrix', join(root, 'var'))
      .replace('/usr/bin/psql', join(helpers, 'psql')));
    const resume = () => run('bash', [hostControl, 'resume_source', upgradeId], {
      timeout: 5000,
      env: { ...process.env, PATH: `${helpers}:${process.env.PATH}`, UPGRADE_FIXTURE_ROOT: root },
    });

    await expect(resume()).rejects.toMatchObject({ code: 4 });
    await expect(readFile(fence)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(resume()).resolves.toBeDefined();
    expect(await readFile(join(root, 'gateway-restarts'), 'utf8')).toBe('restart --no-block matrix-gateway.service\n'.repeat(2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
