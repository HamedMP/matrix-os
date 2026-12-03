import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const hostBin = resolve(import.meta.dirname, '../../distro/customer-vps/host-bin');
const source = readFileSync(join(hostBin, 'matrix-prepare-host-prerequisites'), 'utf8');

function shellFunction(name: string): string {
  const body = source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0];
  if (!body) throw new Error(`Missing ${name}`);
  return body;
}

describe('host prerequisites on Ubuntu 24.04 and 26.04', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'matrix-ubuntu-2604-')); mkdirSync(join(root, 'etc')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function run(name: string, version: string, path = process.env.PATH) {
    writeFileSync(join(root, 'etc/os-release'), `ID=ubuntu\nVERSION_ID="${version}"\nVERSION_CODENAME=test\n`);
    const matrixDir = join(root, 'opt/matrix');
    mkdirSync(join(matrixDir, 'bin'), { recursive: true });
    copyFileSync(join(hostBin, 'matrix-postgresql-apt-key.asc'), join(matrixDir, 'bin/matrix-postgresql-apt-key.asc'));
    // Ownership needs real root; every other file operation runs for real.
    const script = ['set -euo pipefail', 'root="$1"', 'matrix_dir="$2"',
      'install() { local a=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
      shellFunction('host_os_version'), shellFunction(name), name].join('\n');
    return spawnSync('bash', ['-c', script, 'bash', root, matrixDir], { encoding: 'utf8', env: { ...process.env, PATH: path } });
  }

  it('keeps the distribution client on 24.04', () => {
    const result = run('select_postgres_client', '24.04');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('postgresql-client\n');
    expect(existsSync(join(root, 'etc/apt'))).toBe(false);
  });

  // A Postgres 17+ pg_restore sends transaction_timeout, which the postgres:16
  // server rejects, so every restore would fail with the 26.04 default client.
  it('selects the matching Postgres 16 client on 26.04 and nothing else from that archive', () => {
    const result = run('select_postgres_client', '26.04');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('postgresql-client-16\n');
    const list = readFileSync(join(root, 'etc/apt/sources.list.d/matrix-postgresql.sources'), 'utf8');
    expect(list).toContain('Suites: resolute-pgdg\n');
    expect(list).toContain('Signed-By: /etc/apt/keyrings/matrix-postgresql.asc\n');
    expect(readFileSync(join(root, 'etc/apt/keyrings/matrix-postgresql.asc'), 'utf8'))
      .toBe(readFileSync(join(hostBin, 'matrix-postgresql-apt-key.asc'), 'utf8'));
    expect(readFileSync(join(root, 'etc/apt/preferences.d/matrix-postgresql'), 'utf8')).toBe([
      'Package: *', 'Pin: release o=apt.postgresql.org', 'Pin-Priority: -1', '',
      'Package: postgresql-client-16', 'Pin: release o=apt.postgresql.org', 'Pin-Priority: 500', '',
    ].join('\n'));
  });

  it('ships the PostgreSQL archive key with its published fingerprint', () => {
    const home = join(root, 'gnupg');
    mkdirSync(home, { mode: 0o700 });
    const output = execFileSync('gpg', ['--homedir', home, '--show-keys', '--with-colons',
      join(hostBin, 'matrix-postgresql-apt-key.asc')], { encoding: 'utf8' });
    expect(output.split('\n').find((line) => line.startsWith('fpr:'))).toContain('B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8');
  });

  it.each([['16.16', 0], ['18.6', 1]])('checks the installed client: pg_dump %s', (version, status) => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'pg_dump'), `#!/bin/sh\necho 'pg_dump (PostgreSQL) ${version} (Ubuntu)'\n`, { mode: 0o755 });
    expect(run('verify_postgres_client', '26.04', `${bin}:${process.env.PATH}`).status).toBe(status);
    expect(run('verify_postgres_client', '24.04', `${bin}:${process.env.PATH}`).status).toBe(0);
  });

  // 26.04 ships a second profile named "bwrap" that strips capabilities from
  // sandboxed processes. Whichever loads last wins, so only ours may load.
  it('leaves one bwrap AppArmor profile active', () => {
    mkdirSync(join(root, 'etc/apparmor.d'), { recursive: true });
    const result = run('disable_conflicting_bwrap_profile', '24.04');
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(root, 'etc/apparmor.d/disable'))).toBe(false);

    writeFileSync(join(root, 'etc/apparmor.d/bwrap-userns-restrict'), 'profile bwrap /usr/bin/bwrap {}\n');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(run('disable_conflicting_bwrap_profile', '26.04').status).toBe(0);
    }
    expect(readlinkSync(join(root, 'etc/apparmor.d/disable/bwrap-userns-restrict')))
      .toBe('/etc/apparmor.d/bwrap-userns-restrict');
  });

  it('does not let the golden builder preinstall the distribution Postgres client', () => {
    const builder = readFileSync(resolve(hostBin, '../golden-snapshot-builder-cloud-init.yaml'), 'utf8');
    expect(builder).not.toMatch(/^ {2}- postgresql-client/m);
  });
});
