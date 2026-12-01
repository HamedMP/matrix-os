import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);

it.runIf(process.platform === 'linux').each([
  'distro/customer-vps/matrix-db-backup.sh',
  'distro/customer-vps/host-bin/matrix-db-backup.sh',
])('%s leaves the last good paid backup intact until restoration completes', async (source) => {
  const root = await mkdtemp(join(tmpdir(), 'matrix-paid-backup-guard-'));
  try {
    const matrix = join(root, 'matrix');
    const database = join(root, 'db');
    const helpers = join(matrix, 'bin');
    const history = join(root, 'uploads');
    for (const dir of [helpers, database, join(matrix, 'env')]) await mkdir(dir, { recursive: true });
    await writeFile(join(matrix, 'env/postgres.env'), 'POSTGRES_PASSWORD=fixture\n');
    await writeFile(join(helpers, 'pg_dump'), [
      '#!/usr/bin/env bash',
      'for arg in "$@"; do',
      '  if [[ $arg == --file=* ]]; then printf "fixture" > "${arg#--file=}"; exit 0; fi',
      'done',
      'exit 1',
    ].join('\n'), { mode: 0o700 });
    await writeFile(join(helpers, 'matrixctl'), '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$UPGRADE_FIXTURE_UPLOADS"\n', { mode: 0o700 });
    const backup = join(root, 'backup');
    const script = await readFile(source, 'utf8');
    await writeFile(backup, script.replaceAll('/opt/matrix', matrix).replaceAll('/var/lib/matrix/db', database));
    const runBackup = (mode = 'true') => run('bash', [backup], {
      timeout: 5000,
      env: {
        ...process.env, PATH: `${helpers}:${process.env.PATH}`, MATRIX_PAID_FREE_RESTORE: mode,
        MATRIX_RUNTIME_SLOT: 'primary', MATRIX_FREE_UPGRADE_STAGED: 'false', UPGRADE_FIXTURE_UPLOADS: history,
      },
    });

    await runBackup();
    await expect(readFile(history)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(join(matrix, 'restore-complete'), '');
    await runBackup();
    await expect(readFile(history)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(join(database, 'paid-home-restored'), '');
    await runBackup();
    expect(await readFile(history, 'utf8')).toMatch(/^r2 put-latest system\/db\/snapshots\//m);

    await rm(join(matrix, 'restore-complete'));
    await rm(join(database, 'paid-home-restored'));
    await rm(history);
    await runBackup('false');
    expect(await readFile(history, 'utf8')).toMatch(/^r2 put-latest system\/db\/snapshots\//m);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
