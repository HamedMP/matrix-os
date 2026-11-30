import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

it.runIf(process.platform === 'linux')('starts terminal recovery only before the staged copy or after promotion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'matrix-upgrade-terminal-'));
  try {
    const unit = await readFile('distro/customer-vps/systemd/matrix-terminal-runtime.service', 'utf8');
    const conditions = unit.split('\n').filter(line => line.startsWith('ConditionPathExists='))
      .map(line => line.replace('/opt/matrix/', root + '/'));
    for (const relativePath of ['restore-complete', 'bin/matrix-terminal-runtime', 'app/TERMINAL_RUNTIME_GENERATION']) {
      const path = join(root, relativePath);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, '');
    }
    const condition = () => {
      const result = spawnSync('systemd-analyze', ['condition', ...conditions], { timeout: 5000, encoding: 'utf8' });
      expect(result.error).toBeUndefined();
      return result.status;
    };
    expect(condition()).toBe(0);
    await writeFile(join(root, 'free-upgrade-payload-installed'), '');
    expect(condition()).toBe(1);
    await writeFile(join(root, 'free-upgrade-promoted'), '');
    expect(condition()).toBe(0);
    await writeFile(join(root, 'free-upgrade-fence'), '');
    expect(condition()).toBe(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
