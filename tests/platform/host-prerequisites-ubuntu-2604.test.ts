import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

  function run(name: string, version: string, path = process.env.PATH, helpers: string[] = []) {
    writeFileSync(join(root, 'etc/os-release'), `ID=ubuntu\nVERSION_ID="${version}"\nVERSION_CODENAME=test\n`);
    const matrixDir = join(root, 'opt/matrix');
    mkdirSync(join(matrixDir, 'bin'), { recursive: true });
    copyFileSync(join(hostBin, 'matrix-postgresql-apt-key.asc'), join(matrixDir, 'bin/matrix-postgresql-apt-key.asc'));
    // Ownership needs real root; every other file operation runs for real.
    const script = ['set -euo pipefail', 'root="$1"', 'matrix_dir="$2"',
      'install() { local a=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
      shellFunction('host_os_version'), ...helpers.map(shellFunction), shellFunction(name), name].join('\n');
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
    const result = run('select_postgres_client', '26.04', process.env.PATH, ['write_apt_file']);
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

  // apt reads these files on every run, so an interrupted write must never
  // leave a truncated source, pin or key behind.
  it('replaces the archive files whole or not at all', () => {
    const apt = join(root, 'etc/apt');
    const files = ['sources.list.d/matrix-postgresql.sources', 'preferences.d/matrix-postgresql', 'keyrings/matrix-postgresql.asc'];
    for (const file of files) {
      mkdirSync(join(apt, file, '..'), { recursive: true });
      writeFileSync(join(apt, file), 'previous\n');
    }
    const bin = join(root, 'failing-bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'mv'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const result = run('select_postgres_client', '26.04', `${bin}:${process.env.PATH}`, ['write_apt_file']);
    expect(result.status).not.toBe(0);
    for (const file of files) {
      expect(readFileSync(join(apt, file), 'utf8')).toBe('previous\n');
      expect(readdirSync(join(apt, file, '..')).filter((name) => name.startsWith('.'))).toEqual([]);
    }
  });

  it('ships the PostgreSQL archive key with its published fingerprint', () => {
    const home = join(root, 'gnupg');
    mkdirSync(home, { mode: 0o700 });
    const output = execFileSync('gpg', ['--homedir', home, '--show-keys', '--with-colons',
      join(hostBin, 'matrix-postgresql-apt-key.asc')], { encoding: 'utf8' });
    expect(output.split('\n').find((line) => line.startsWith('fpr:'))).toContain('B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8');
  });

  function postgresClients(dumpVersion: string, restoreVersion = dumpVersion): string {
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'pg_dump'), `#!/bin/sh\necho 'pg_dump (PostgreSQL) ${dumpVersion} (Ubuntu)'\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'pg_restore'), `#!/bin/sh\necho 'pg_restore (PostgreSQL) ${restoreVersion} (Ubuntu)'\n`, { mode: 0o755 });
    return `${bin}:${process.env.PATH}`;
  }

  it.each([['16.16', '16.16', 0], ['18.6', '18.6', 1], ['16.16', '18.6', 1]])(
    'checks the installed clients: pg_dump %s, pg_restore %s',
    (dumpVersion, restoreVersion, status) => {
      const path = postgresClients(dumpVersion, restoreVersion);
      const helpers = ['postgres_client_matches'];
      expect(run('verify_postgres_client', '26.04', path, helpers).status).toBe(status);
      expect(run('verify_postgres_client', '24.04', path, helpers).status).toBe(0);
    },
  );

  // ENG-695: an older bundle installs Ubuntu's version 18 client on 26.04. The
  // readiness marker must not hide that, or restores fail on every later boot.
  it.each([
    ['26.04', '16.16', '16.16', 0],
    ['26.04', '18.6', '18.6', 1],
    ['26.04', '16.16', '18.6', 1],
    ['24.04', '18.6', '18.6', 0],
  ])('on %s trusts the readiness marker with pg_dump %s and pg_restore %s only when it matches', (os, dumpVersion, restoreVersion, status) => {
    const path = postgresClients(dumpVersion, restoreVersion);
    writeFileSync(join(root, 'etc/os-release'), `ID=ubuntu\nVERSION_ID="${os}"\n`);
    mkdirSync(join(root, 'opt/matrix'), { recursive: true });
    writeFileSync(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'), 'version=1\n');
    const script = ['set -euo pipefail', 'root="$1"', 'matrix_dir="$root/opt/matrix"', 'marker="$matrix_dir/HOST_PREREQUISITES_READY"',
      'HOST_PREREQUISITES_VERSION=1', 'prerequisites_present() { return 0; }', shellFunction('host_os_version'),
      shellFunction('postgres_client_matches'), shellFunction('prerequisites_ready'), 'prerequisites_ready'].join('\n');
    const result = spawnSync('bash', ['-c', script, 'bash', root], { encoding: 'utf8', env: { ...process.env, PATH: path } });
    expect(result.status, result.stderr).toBe(status);
  });

  // pg_wrapper runs the newest installed client, so version 16 only takes
  // effect once Ubuntu's newer client packages are gone. dpkg, unlike apt-get,
  // never removes dependents such as an owner-installed postgresql-18 server.
  function removeClients(os: string, dependent: boolean) {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const calls = join(root, 'calls');
    const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    stub('dpkg-query', "printf '%s\\n' 'ii  postgresql-client' 'ii  postgresql-client-16' 'ii  postgresql-client-18' 'ii  postgresql-client-common' 'rc  postgresql-client-17'");
    stub('apt-get', `echo "apt-get $*" >>'${calls}'`);
    stub('dpkg', `echo "dpkg $*" >>'${calls}'\n${dependent ? 'echo "dpkg: dependency problems prevent removal of postgresql-client-18:\n postgresql-18 depends on postgresql-client-18." >&2; exit 1' : ''}`);
    stub('timeout', 'while [[ "$1" == --* ]]; do shift; done; shift; exec "$@"');
    const result = run('remove_newer_postgres_clients', os, `${bin}:${process.env.PATH}`);
    return { result, calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [] };
  }

  it('on 26.04 removes exactly the newer client packages with dpkg, never apt-get', () => {
    const { result, calls } = removeClients('26.04', false);
    expect(result.status, result.stderr).toBe(0);
    expect(calls).toEqual([
      'dpkg --no-act --remove postgresql-client postgresql-client-18',
      'dpkg --remove postgresql-client postgresql-client-18',
    ]);
  });

  it('on 24.04 removes nothing', () => {
    const { result, calls } = removeClients('24.04', false);
    expect(result.status, result.stderr).toBe(0);
    expect(calls).toEqual([]);
  });

  it('removes nothing and fails when another package depends on a newer client', () => {
    const { result, calls } = removeClients('26.04', true);
    expect(result.status).not.toBe(0);
    expect(calls).toEqual(['dpkg --no-act --remove postgresql-client postgresql-client-18']);
    expect(result.stderr).toContain('matrix host prerequisite conflict: installed packages depend on postgresql-client postgresql-client-18');
  });

  // set -e: a failed removal stops the script before certify writes the marker.
  it('stops before certification when newer clients cannot be removed', () => {
    const install = source.slice(source.indexOf('remove_newer_postgres_clients\nverify_postgres_client'));
    expect(install.indexOf('certify_prerequisites')).toBeGreaterThan(0);
    expect(source).not.toMatch(/remove_newer_postgres_clients \|\||remove_newer_postgres_clients;? *\|\|/);
    expect(source.split('\n').slice(0, 3).join('\n')).toContain('set -euo pipefail');
    expect(shellFunction('remove_newer_postgres_clients')).not.toMatch(/--force|apt-get/);
  });

  it('removes newer clients after installing version 16 and before verifying it', () => {
    const install = source.slice(source.indexOf('postgres_client="$(select_postgres_client)"'));
    expect(install.indexOf('"$postgres_client"')).toBeGreaterThan(-1);
    expect(install.indexOf('remove_newer_postgres_clients\n')).toBeGreaterThan(install.indexOf('"$postgres_client"'));
    expect(install.indexOf('verify_postgres_client\n')).toBeGreaterThan(install.indexOf('remove_newer_postgres_clients\n'));
    const certify = shellFunction('certify_prerequisites');
    expect(certify.indexOf('verify_postgres_client || return 1')).toBeGreaterThan(-1);
    expect(certify.indexOf('write_readiness_marker')).toBeGreaterThan(certify.indexOf('verify_postgres_client'));
  });

  it('does not let the golden builder preinstall the distribution Postgres client', () => {
    const builder = readFileSync(resolve(hostBin, '../golden-snapshot-builder-cloud-init.yaml'), 'utf8');
    expect(builder).not.toMatch(/^ {2}- postgresql-client/m);
  });
});

const OLD_PROFILE = 'profile bwrap /usr/bin/bwrap flags=(unconfined) {';

// Ubuntu 26.04 keeps its own "bwrap" profile. Only the matrix group gets an
// unrestricted copy, which must follow every bubblewrap package update. The host
// scripts need GNU coreutils and dpkg, so macOS checkouts skip them; CI is Linux.
describe.runIf(process.platform === 'linux')('bubblewrap on Ubuntu 26.04', () => {
  const helper = join(hostBin, 'matrix-configure-bwrap');
  let root: string;
  let bin: string;
  let calls: string;
  const at = (path: string) => join(root, path);
  const copy = 'usr/local/libexec/matrix-sandbox/bwrap';
  const loaded = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'matrix-bwrap-'));
    bin = at('test-bin');
    calls = at('parser-calls');
    for (const directory of ['test-bin', 'usr/bin', 'etc/apparmor.d', 'usr/local/bin']) mkdirSync(at(directory), { recursive: true });
    writeFileSync(at('usr/bin/bwrap'), 'package build 1', { mode: 0o755 });
    writeFileSync(at('etc/apparmor.d/bwrap-userns-restrict'), 'profile bwrap /usr/bin/bwrap flags=(attach_disconnected) {}\n');
    const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    stub('getent', 'echo matrix:x:1:');
    stub('systemctl', 'case "$*" in "is-active --quiet apparmor"|"reload apparmor") ;; *) exit 1 ;; esac');
    stub('apparmor_parser', `echo "$*" >>'${calls}'`);
    // Ownership needs real root; record it and do every other operation for real.
    stub('install', `a=(); while [ $# -gt 0 ]; do case "$1" in -o|-g) echo "$2" >>'${at('owners')}'; shift 2 ;; *) a+=("$1"); shift ;; esac; done; exec /usr/bin/install "\${a[@]}"`);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const env = () => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, MATRIX_HOST_PREREQUISITES_ROOT: root });
  const configure = () => spawnSync('bash', [helper], { encoding: 'utf8', env: env() });

  it('installs a group-only copy with its own profile and leaves the Ubuntu profile alone', () => {
    const result = configure();
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(at(copy), 'utf8')).toBe('package build 1');
    expect(lstatSync(at(copy)).mode & 0o777).toBe(0o750);
    expect(readFileSync(at('owners'), 'utf8').trim().split('\n').slice(-2)).toEqual(['root', 'matrix']);
    expect(readFileSync(at('etc/apparmor.d/matrix-bwrap'), 'utf8'))
      .toContain('profile matrix-bwrap /usr/local/libexec/matrix-sandbox/bwrap flags=(unconfined) {\n  userns,');
    expect(loaded()).toEqual([`-r ${at('etc/apparmor.d/matrix-bwrap')}`]);
    expect(readdirSync(at('etc/apparmor.d')).sort()).toEqual(['bwrap-userns-restrict', 'matrix-bwrap']);
    expect(readlinkSync(at('usr/local/bin/bwrap'))).toBe('/usr/local/libexec/matrix-sandbox/bwrap');
    expect(readdirSync(at('usr/local/libexec/matrix-sandbox'))).toEqual(['bwrap']);
  });

  it('refreshes the copy after a package update and removes it with the package', () => {
    expect(configure().status).toBe(0);
    expect(readFileSync(at('etc/apt/apt.conf.d/99matrix-bwrap'), 'utf8')).toContain('/opt/matrix/bin/matrix-configure-bwrap');
    writeFileSync(at('usr/bin/bwrap'), 'package build 2');
    expect(configure().status).toBe(0);
    expect(readFileSync(at(copy), 'utf8')).toBe('package build 2');
    rmSync(at('usr/bin/bwrap'));
    expect(configure().status).toBe(1);
    expect(existsSync(at(copy))).toBe(false);
  });

  it('restores the Ubuntu profile where an older Matrix installer replaced it', () => {
    writeFileSync(at('etc/apparmor.d/bwrap'), `${OLD_PROFILE}\n  userns,\n}\n`);
    expect(configure().status).toBe(0);
    expect(existsSync(at('etc/apparmor.d/bwrap'))).toBe(false);
    expect(loaded()).toContain(`-r ${at('etc/apparmor.d/bwrap-userns-restrict')}`);
  });

  it('keeps an existing /usr/local/bin/bwrap and says so', () => {
    symlinkSync('/opt/owner/bwrap', at('usr/local/bin/bwrap'));
    const result = configure();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('keeping the existing /usr/local/bin/bwrap');
    expect(readlinkSync(at('usr/local/bin/bwrap'))).toBe('/opt/owner/bwrap');
  });

  // Every script that configures AppArmor for bwrap, run as each Ubuntu version.
  it.each([
    ['matrix-prepare-host-prerequisites', '../../distro/customer-vps/host-bin/matrix-prepare-host-prerequisites', true],
    ['matrix-install-developer-tools', '../../distro/customer-vps/host-bin/matrix-install-developer-tools', true],
    ['install-server.sh', '../../scripts/install-server.sh', false],
  ])('%s writes the "bwrap" profile on 24.04 only', (name, path, callsHelper) => {
    const body = readFileSync(resolve(import.meta.dirname, path), 'utf8').match(/^configure_bwrap_apparmor\(\) \{[\s\S]*?^EOF$[\s\S]*?^\}/m)?.[0];
    expect(body, `${name} has no configure_bwrap_apparmor`).toBeTruthy();
    const script = at('script/run');
    mkdirSync(at('script'));
    mkdirSync(at('opt/matrix/bin'), { recursive: true });
    for (const directory of ['script', 'opt/matrix/bin']) {
      writeFileSync(at(`${directory}/matrix-configure-bwrap`), `#!/bin/sh\ntouch '${at('helper-ran')}'\n`, { mode: 0o755 });
    }
    writeFileSync(script, ['set -euo pipefail', `root='${root}'`, 'matrix_dir="$root/opt/matrix"', 'fail() { exit 9; }', 'run_required() { shift; "$@"; }',
      (body ?? '').replaceAll('/etc/', `${root}/etc/`).replaceAll(`%/}${root}/etc/`, '%/}/etc/'),
      source.match(/^host_os_version\(\) \{[\s\S]*?^\}/m)![0], shellFunction('refresh_sandbox_bwrap'), 'configure_bwrap_apparmor'].join('\n'));
    const runAs = (version: string) => {
      writeFileSync(at('etc/os-release'), `ID=ubuntu\nVERSION_ID="${version}"\n`);
      const result = spawnSync('bash', [script], { encoding: 'utf8', env: env() });
      expect(result.status, result.stderr).toBe(0);
    };
    runAs('26.04');
    expect(existsSync(at('etc/apparmor.d/bwrap'))).toBe(false);
    expect(existsSync(at('helper-ran'))).toBe(callsHelper);
    rmSync(at('helper-ran'), { force: true });
    runAs('24.04');
    expect(readFileSync(at('etc/apparmor.d/bwrap'), 'utf8')).toContain(OLD_PROFILE);
    expect(existsSync(at('helper-ran'))).toBe(false);
  });

  it('refreshes on every prerequisites path, including snapshot certification', () => {
    const modes = source.slice(source.indexOf('if [ "$mode" = --certify-only ]'));
    const certify = modes.slice(0, modes.indexOf('\nfi\n'));
    const ready = modes.slice(modes.indexOf('if prerequisites_ready'), modes.indexOf('apt_get_update()'));
    const install = modes.slice(modes.indexOf('verify_postgres_client\n'));
    for (const branch of [certify, ready]) expect(branch).toContain('refresh_sandbox_bwrap');
    expect(install).toContain('configure_bwrap_apparmor');
    const refresh = (version: string) => {
      writeFileSync(at('etc/os-release'), `ID=ubuntu\nVERSION_ID="${version}"\n`);
      mkdirSync(at('opt/matrix/bin'), { recursive: true });
      writeFileSync(at('opt/matrix/bin/matrix-configure-bwrap'), `#!/bin/sh\ntouch '${at('helper-ran')}'\n`, { mode: 0o755 });
      const script = join(bin, 'run');
      writeFileSync(script, ['set -euo pipefail', `root='${root}'`, 'matrix_dir="$root/opt/matrix"', shellFunction('host_os_version'), shellFunction('refresh_sandbox_bwrap'), 'refresh_sandbox_bwrap'].join('\n'));
      expect(spawnSync('bash', [script], { env: env() }).status).toBe(0);
    };
    refresh('24.04');
    expect(existsSync(at('helper-ran'))).toBe(false);
    expect(existsSync(at('etc/apparmor.d/bwrap'))).toBe(false);
    refresh('26.04');
    expect(existsSync(at('helper-ran'))).toBe(true);
  });

  it('guards the cloud-init fallback and ships the helper executable', () => {
    const cloudInit = readFileSync(resolve(hostBin, '../cloud-init.yaml'), 'utf8');
    expect(cloudInit).toContain("grep -q 26.04 /etc/os-release || cat >/etc/apparmor.d/bwrap <<'EOF'");
    expect(readFileSync(resolve(hostBin, '../../../scripts/build-host-bundle.sh'), 'utf8'))
      .toContain('chmod 0755 "$STAGE_DIR/bin/matrix-configure-bwrap"');
  });
});
