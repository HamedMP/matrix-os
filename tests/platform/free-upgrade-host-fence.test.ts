import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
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
