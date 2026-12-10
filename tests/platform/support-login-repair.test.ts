import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGoldenHostTestCommands } from '../helpers/golden-host-test-commands.js';

const repoRoot = resolve(import.meta.dirname, '../..');
const hostBin = join(repoRoot, 'distro/customer-vps/host-bin');
const fixture = join(repoRoot, 'tests/fixtures/support-login-repair-isolated.sh');
const prerequisites = join(hostBin, 'matrix-prepare-host-prerequisites');
const namespaceRunner = [
  ['unshare', '-Ur', '-m'],
  ['bwrap', '--unshare-user', '--uid', '0', '--gid', '0', '--cap-add', 'ALL', '--dev-bind', '/', '/'],
].find(([command, ...args]) => spawnSync(command!, [...args, 'mount', '-t', 'tmpfs', 'tmpfs', '/etc']).status === 0);

let directory: string;
beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'matrix-support-repair-keys-'));
  for (const name of ['active', 'other']) {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'matrix-support', '-f', join(directory, name)]);
  }
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe('support login repair during a host bundle update', () => {
  // Optional locally; the required "Protected Funded Host Root Contracts" job runs every scenario.
  const scenarios = [
    ['managed-missing', 'gives a managed VPS that never had the login a working one, once'],
    ['self-hosted', 'never adds operator access to a self-hosted computer'],
    ['legacy-self-hosted', 'recognizes a self-hosted computer without the explicit flag'],
    ['no-host-env', 'does nothing when the machine cannot be identified'],
    ['no-bundled-key', 'does nothing when the release carries no key'],
    ['existing-login', 'keeps an existing login and key'],
    ['removed-after-install', 'does not restore a login that was removed later'],
    ['retry-after-failure', 'finishes on a later update after a failed attempt'],
    ['symlinked-key', 'refuses a symlinked key'],
    ['platform-rotated', 'never installs a key the platform has rotated out'],
    ['platform-no-key', 'installs nothing when the platform authorizes no key'],
    ['platform-unreachable', 'installs nothing until the platform confirms the key'],
    ['pending-stale-key', 'revokes a rotated-out key left by an unfinished attempt'],
    ['pending-stale-key-empty-bundle', 'revokes a rotated-out key even when the release has no key'],
    ['pending-staged-rotation', 'leaves a login alone once an operator staged a rotation'],
  ] as const;
  it('runs every scenario in the required CI job', () => {
    const runner = readFileSync(join(repoRoot, 'scripts/ci/run-support-login-repair-tests.sh'), 'utf8');
    expect(runner.match(/^scenarios=\(([^)]*)\)/m)?.[1]?.trim().split(/\s+/)).toEqual(scenarios.map(([name]) => name));
    expect(readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8')).toContain('run-support-login-repair-tests.sh sudo -n unshare -m');
  });
  it.skipIf(!namespaceRunner).each(scenarios)('%s: %s', (scenario) => {
    const [command, ...args] = namespaceRunner!;
    const result = spawnSync(command!, [
      ...args, 'bash', fixture, hostBin, join(directory, 'active.pub'), join(directory, 'other.pub'), scenario,
    ], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  });

  it.each([0, 1])('keeps the update going when the repair exits %i', async (status) => {
    const commands = await createGoldenHostTestCommands(process.env.PATH ?? '');
    const script = join(directory, 'prerequisites');
    try {
      await commands.copyPrerequisiteFixture(prerequisites, script);
    } finally {
      await commands.cleanup();
    }
    const step = readFileSync(script, 'utf8').match(/^ensure_support_login\(\) \{[\s\S]*?^\}/m)?.[0];
    expect(step).toBeDefined();
    const run = () => spawnSync('bash', ['-c', `set -euo pipefail\n${step}\nroot=/\nmatrix_dir="$1"\nensure_support_login\necho continued`,
      'bash', join(directory, 'matrix')], { encoding: 'utf8' });
    rmSync(join(directory, 'matrix'), { recursive: true, force: true });
    expect(run().stdout).toBe('continued\n');
    mkdirSync(join(directory, 'matrix/bin'), { recursive: true });
    writeFileSync(join(directory, 'matrix/bin/matrix-ensure-support-login'), `echo ran\nexit ${status}\n`);
    const present = run();
    expect(present.status, present.stderr).toBe(0);
    expect(present.stdout).toBe('ran\ncontinued\n');
  });

  it('stages a validated key, or an empty file when none is configured', () => {
    const source = readFileSync(join(repoRoot, 'scripts/build-host-bundle.sh'), 'utf8');
    const stage = source.match(/^# BEGIN support public key[\s\S]*?^# END support public key$/m)?.[0];
    expect(stage).toBeDefined();
    const run = (key: string) => {
      mkdirSync(join(directory, 'stage/bin'), { recursive: true });
      execFileSync('cp', [join(hostBin, 'matrix-support-access'), join(directory, 'stage/bin/')]);
      const result = spawnSync('bash', ['-c', `set -euo pipefail\n${stage}`], {
        encoding: 'utf8', env: { ...process.env, STAGE_DIR: join(directory, 'stage'), MATRIX_SUPPORT_SSH_PUBLIC_KEY: key },
      });
      return { status: result.status, staged: readFileSync(join(directory, 'stage/bin/matrix-support-public-key'), 'utf8') };
    };
    const key = readFileSync(join(directory, 'active.pub'), 'utf8');
    expect(run(key.trim())).toEqual({ status: 0, staged: key });
    // The raw .pub file from ssh-keygen, with its final newline, or a CRLF copy.
    expect(run(key)).toEqual({ status: 0, staged: key });
    expect(run(`${key.trim()}\r\n`)).toEqual({ status: 0, staged: key });
    expect(run('')).toEqual({ status: 0, staged: '' });
    expect(run('command="id" ssh-ed25519 AAAA').status).not.toBe(0);
    const other = readFileSync(join(directory, 'other.pub'), 'utf8');
    expect(run(key + other).status).not.toBe(0);
    expect(run(`${key.trim()}\n\n${other}`).status).not.toBe(0);
  });

  it('installs the key validator in the isolated bundle builder', () => {
    // --no-install-recommends leaves out the SSH client that git only recommends.
    const packages = readFileSync(join(repoRoot, 'scripts/host-bundle-builder.Dockerfile'), 'utf8')
      .match(/apt-get install -y --no-install-recommends([\s\S]*?)&&/)?.[1];
    expect(packages?.split(/[\s\\]+/)).toContain('openssh-client');
  });
});
