import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGoldenHostTestCommands, goldenHostSystemCommand } from '../helpers/golden-host-test-commands.js';

const execFileAsync = promisify(execFile);
const sanitizePath = 'distro/customer-vps/host-bin/matrix-golden-snapshot-sanitize';
const validatePath = 'distro/customer-vps/host-bin/matrix-golden-snapshot-validate';
const activatePath = 'distro/customer-vps/host-bin/matrix-golden-snapshot-activate';
const fastPathPath = 'distro/customer-vps/host-bin/matrix-golden-snapshot-fast-path';
const awsCliSmokePath = 'distro/customer-vps/host-bin/matrix-aws-cli-smoke';
const prerequisitesPath = 'distro/customer-vps/host-bin/matrix-prepare-host-prerequisites';
const sitesNginxHelperPath = 'distro/customer-vps/host-bin/matrix-configure-sites-nginx';
const serviceDiagnosticsPath = 'distro/customer-vps/host-bin/matrix-golden-service-diagnostics';
const bootstrapAttestationPath = 'distro/customer-vps/host-bin/matrix-write-bootstrap-attestation';

describe('golden snapshot host scripts', () => {
  const originalPath = process.env.PATH ?? '';
  let commands: Awaited<ReturnType<typeof createGoldenHostTestCommands>>;
  beforeAll(async () => {
    commands = await createGoldenHostTestCommands(originalPath);
    process.env.PATH = commands.path;
  });
  afterAll(async () => {
    process.env.PATH = originalPath;
    await commands?.cleanup();
  });
  it('derives and atomically records coarse exact-snapshot bootstrap evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-bootstrap-attestation-'));
    await mkdir(join(root, 'opt/matrix/env'), { recursive: true });
    await mkdir(join(root, 'var/log'), { recursive: true });
    await mkdir(join(root, 'var/lib/matrix'), { recursive: true });
    await mkdir(join(root, 'tmp'), { recursive: true });
    await writeFile(join(root, 'opt/matrix/env/host.env'), [
      'MATRIX_IMAGE_VERSION=v2026.08.20-test',
      'MATRIX_IMAGE_SOURCE=snapshot',
      `MATRIX_TARGET_BUNDLE_SHA256=${'a'.repeat(64)}`,
      '',
    ].join('\n'));
    await writeFile(join(root, 'var/log/cloud-init-output.log'), [
      'matrix-host: exact golden snapshot fast path selected',
      'matrix-host-timing phase=system_prerequisites_ready elapsed_seconds=1 image_source=snapshot',
      'matrix-host-timing phase=host_bundle_ready elapsed_seconds=2 image_source=snapshot',
      'matrix-host-timing phase=core_services_started elapsed_seconds=9 image_source=snapshot',
      '',
    ].join('\n'));

    await expect(execFileAsync('bash', [bootstrapAttestationPath], {
      env: {
        ...process.env,
        MATRIX_BOOTSTRAP_ATTESTATION_ROOT: root,
        MATRIX_BOOTSTRAP_ATTESTATION_WAIT_SECONDS: '0',
      },
    })).resolves.toMatchObject({ stdout: '' });

    const outputPath = join(root, 'var/lib/matrix/bootstrap-attestation.json');
    expect(JSON.parse(await readFile(outputPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      targetBundleVersion: 'v2026.08.20-test',
      imageSource: 'snapshot',
      fastPathSelected: true,
      fullBundleDownloaded: false,
      systemPrerequisitesReused: true,
      bundleArchivePresent: false,
      targetBundleSha256: 'a'.repeat(64),
      timing: {
        systemPrerequisitesReadySeconds: 1,
        hostBundleReadySeconds: 2,
        coreServicesStartedSeconds: 9,
      },
    });
    expect((await stat(outputPath)).mode & 0o777).toBe(0o644);
  });

  it('preserves valid first-boot evidence instead of rewriting it after an update', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-bootstrap-attestation-existing-'));
    const outputPath = join(root, 'var/lib/matrix/bootstrap-attestation.json');
    const original = {
      schemaVersion: 1,
      targetBundleVersion: 'v2026.08.20-test',
      imageSource: 'snapshot',
      fastPathSelected: true,
      fullBundleDownloaded: false,
      systemPrerequisitesReused: true,
      bundleArchivePresent: false,
      targetBundleSha256: 'a'.repeat(64),
      timing: {
        systemPrerequisitesReadySeconds: 1,
        hostBundleReadySeconds: 2,
        coreServicesStartedSeconds: 9,
      },
    };
    await mkdir(join(root, 'var/lib/matrix'), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(original)}\n`);

    await expect(execFileAsync('bash', [bootstrapAttestationPath], {
      env: {
        ...process.env,
        MATRIX_BOOTSTRAP_ATTESTATION_ROOT: root,
        MATRIX_BOOTSTRAP_ATTESTATION_WAIT_SECONDS: '0',
      },
    })).resolves.toMatchObject({ stdout: '' });

    expect(JSON.parse(await readFile(outputPath, 'utf8'))).toEqual(original);
  });

  it('fails closed instead of replacing invalid existing bootstrap evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-bootstrap-attestation-invalid-'));
    const outputPath = join(root, 'var/lib/matrix/bootstrap-attestation.json');
    await mkdir(join(root, 'var/lib/matrix'), { recursive: true });
    await writeFile(outputPath, '{"schemaVersion":2}\n');

    await expect(execFileAsync('bash', [bootstrapAttestationPath], {
      env: {
        ...process.env,
        MATRIX_BOOTSTRAP_ATTESTATION_ROOT: root,
        MATRIX_BOOTSTRAP_ATTESTATION_WAIT_SECONDS: '0',
      },
    })).rejects.toMatchObject({ code: 68 });
    expect(await readFile(outputPath, 'utf8')).toBe('{"schemaVersion":2}\n');
  });

  it('rejects ambiguous bootstrap logs instead of guessing which path ran', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-bootstrap-attestation-ambiguous-'));
    await mkdir(join(root, 'opt/matrix/env'), { recursive: true });
    await mkdir(join(root, 'var/log'), { recursive: true });
    await writeFile(join(root, 'opt/matrix/env/host.env'), [
      'MATRIX_IMAGE_VERSION=v2026.08.20-test',
      'MATRIX_IMAGE_SOURCE=snapshot',
      `MATRIX_TARGET_BUNDLE_SHA256=${'a'.repeat(64)}`,
      '',
    ].join('\n'));
    await writeFile(join(root, 'var/log/cloud-init-output.log'), [
      'matrix-host: exact golden snapshot fast path selected',
      'matrix-host: full bootstrap required',
      'matrix-host-timing phase=system_prerequisites_ready elapsed_seconds=1 image_source=snapshot',
      'matrix-host-timing phase=host_bundle_ready elapsed_seconds=2 image_source=snapshot',
      'matrix-host-timing phase=core_services_started elapsed_seconds=9 image_source=snapshot',
      '',
    ].join('\n'));

    await expect(execFileAsync('bash', [bootstrapAttestationPath], {
      env: {
        ...process.env,
        MATRIX_BOOTSTRAP_ATTESTATION_ROOT: root,
        MATRIX_BOOTSTRAP_ATTESTATION_WAIT_SECONDS: '0',
      },
    })).rejects.toMatchObject({ code: 66 });
    await expect(stat(join(root, 'var/lib/matrix/bootstrap-attestation.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('records full-download evidence for a clean-image bootstrap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-bootstrap-attestation-full-'));
    await mkdir(join(root, 'opt/matrix/env'), { recursive: true });
    await mkdir(join(root, 'var/log'), { recursive: true });
    await mkdir(join(root, 'var/lib/matrix'), { recursive: true });
    await mkdir(join(root, 'tmp'), { recursive: true });
    await writeFile(join(root, 'opt/matrix/env/host.env'), [
      'MATRIX_IMAGE_VERSION=v2026.08.20-test',
      'MATRIX_IMAGE_SOURCE=clean_image',
      `MATRIX_TARGET_BUNDLE_SHA256=${'b'.repeat(64)}`,
      '',
    ].join('\n'));
    await writeFile(join(root, 'var/log/cloud-init-output.log'), [
      'matrix-host: full bootstrap required',
      'matrix-host-timing phase=system_prerequisites_ready elapsed_seconds=31 image_source=clean_image',
      'matrix-host-timing phase=host_bundle_ready elapsed_seconds=62 image_source=clean_image',
      'matrix-host-timing phase=core_services_started elapsed_seconds=81 image_source=clean_image',
      '',
    ].join('\n'));
    await writeFile(join(root, 'tmp/matrix-host.tgz'), 'bundle');
    await writeFile(join(root, 'tmp/matrix-host.tgz.sha256'), `${'b'.repeat(64)}  matrix-host.tgz\n`);

    await execFileAsync('bash', [bootstrapAttestationPath], {
      env: {
        ...process.env,
        MATRIX_BOOTSTRAP_ATTESTATION_ROOT: root,
        MATRIX_BOOTSTRAP_ATTESTATION_WAIT_SECONDS: '0',
      },
    });

    expect(JSON.parse(await readFile(
      join(root, 'var/lib/matrix/bootstrap-attestation.json'),
      'utf8',
    ))).toMatchObject({
      targetBundleVersion: 'v2026.08.20-test',
      imageSource: 'clean_image',
      fastPathSelected: false,
      fullBundleDownloaded: true,
      systemPrerequisitesReused: false,
      bundleArchivePresent: true,
      targetBundleSha256: 'b'.repeat(64),
    });
  });

  it('allows the fast path only for a baked exact-bundle snapshot', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-fast-path-'));
    const appDir = join(root, 'opt/matrix/app');
    await mkdir(appDir, { recursive: true });
    await writeFile(join(root, 'opt/matrix/golden-snapshot-system-ready'), 'matrix-host-prerequisites-v1\n');
    await writeFile(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'), 'version=1\n');
    await writeFile(join(appDir, 'BUNDLE_VERSION'), 'v2026.08.19-test\n');
    await writeFile(join(appDir, 'BUNDLE_SHA256'), `${'a'.repeat(64)}\n`);
    await chmod(fastPathPath, 0o755);

    const exactEnv = {
      ...process.env,
      MATRIX_GOLDEN_SNAPSHOT_ROOT: root,
      MATRIX_IMAGE_SOURCE: 'snapshot',
      MATRIX_IMAGE_VERSION: 'v2026.08.19-test',
      MATRIX_SNAPSHOT_SOURCE_VERSION: 'v2026.08.19-test',
      MATRIX_TARGET_BUNDLE_SHA256: 'a'.repeat(64),
    };
    await expect(execFileAsync(fastPathPath, [], { env: exactEnv })).resolves.toMatchObject({ stdout: '' });

    await expect(execFileAsync(fastPathPath, [], {
      env: { ...exactEnv, MATRIX_TARGET_BUNDLE_SHA256: 'b'.repeat(64) },
    })).rejects.toMatchObject({ code: 1 });
    await expect(execFileAsync(fastPathPath, [], {
      env: { ...exactEnv, MATRIX_SNAPSHOT_SOURCE_VERSION: 'older' },
    })).rejects.toMatchObject({ code: 1 });
  });

  it('loads canonical snapshot inputs when the cloud-init launcher did not export them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-fast-path-host-env-'));
    const appDir = join(root, 'opt/matrix/app');
    const envDir = join(root, 'opt/matrix/env');
    await mkdir(appDir, { recursive: true });
    await mkdir(envDir, { recursive: true });
    await writeFile(join(root, 'opt/matrix/golden-snapshot-system-ready'), 'matrix-host-prerequisites-v1\n');
    await writeFile(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'), 'version=1\n');
    await writeFile(join(appDir, 'BUNDLE_VERSION'), 'v2026.08.20-test\n');
    await writeFile(join(appDir, 'BUNDLE_SHA256'), `${'e'.repeat(64)}\n`);
    await writeFile(join(envDir, 'host.env'), [
      'MATRIX_IMAGE_SOURCE=snapshot',
      'MATRIX_IMAGE_VERSION=v2026.08.20-test',
      'MATRIX_SNAPSHOT_SOURCE_VERSION=v2026.08.20-test',
      `MATRIX_TARGET_BUNDLE_SHA256=${'e'.repeat(64)}`,
      '',
    ].join('\n'));
    await chmod(fastPathPath, 0o755);

    await expect(execFileAsync(fastPathPath, [], {
      env: {
        ...process.env,
        MATRIX_GOLDEN_SNAPSHOT_ROOT: root,
        MATRIX_IMAGE_SOURCE: '',
        MATRIX_IMAGE_VERSION: '',
        MATRIX_SNAPSHOT_SOURCE_VERSION: '',
        MATRIX_TARGET_BUNDLE_SHA256: '',
      },
    })).resolves.toMatchObject({ stdout: '' });

    await writeFile(join(envDir, 'host.env'), [
      'MATRIX_IMAGE_SOURCE=clean_image',
      'MATRIX_IMAGE_VERSION=older',
      'MATRIX_SNAPSHOT_SOURCE_VERSION=',
      `MATRIX_TARGET_BUNDLE_SHA256=${'f'.repeat(64)}`,
      '',
    ].join('\n'));
    await expect(execFileAsync(fastPathPath, [], {
      env: {
        ...process.env,
        MATRIX_GOLDEN_SNAPSHOT_ROOT: root,
        MATRIX_IMAGE_SOURCE: 'snapshot',
        MATRIX_IMAGE_VERSION: 'v2026.08.20-test',
        MATRIX_SNAPSHOT_SOURCE_VERSION: 'v2026.08.20-test',
        MATRIX_TARGET_BUNDLE_SHA256: 'e'.repeat(64),
      },
    })).resolves.toMatchObject({ stdout: '' });
  });

  it('keeps the copied prerequisite fixture bounded by the real timeout command', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-timeout-'));
    try {
      const source = join(root, 'source.sh'), target = join(root, 'fixture.sh');
      await writeFile(source, "#!/bin/bash\n/usr/bin/timeout --kill-after=0.1 0.1 /usr/bin/python3 -I -c 'import time; time.sleep(5)'\n", { mode: 0o755 });
      await commands.copyPrerequisiteFixture(source, target);
      await expect(execFileAsync(target, [], { timeout: 2000 })).rejects.toMatchObject({ code: 124, killed: false });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('re-certifies a missing host-prerequisites marker without bootstrap work', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'matrix-golden-fast-path-recertify-')));
    const appDir = join(root, 'opt/matrix/app');
    const binDir = join(root, 'opt/matrix/bin');
    const fakeBin = join(root, 'test-bin');
    await mkdir(appDir, { recursive: true });
    await mkdir(binDir, { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    await writeFile(join(root, 'opt/matrix/golden-snapshot-system-ready'), 'matrix-host-prerequisites-v1\n');
    await writeFile(join(appDir, 'BUNDLE_VERSION'), 'v2026.08.20-test\n');
    await writeFile(join(appDir, 'BUNDLE_SHA256'), `${'d'.repeat(64)}\n`);
    await commands.copyPrerequisiteFixture(prerequisitesPath, join(binDir, 'matrix-prepare-host-prerequisites'));
    await copyFile(sitesNginxHelperPath, join(binDir, 'matrix-configure-sites-nginx'));
    await chmod(join(binDir, 'matrix-prepare-host-prerequisites'), 0o755);
    await chmod(join(binDir, 'matrix-configure-sites-nginx'), 0o755);
    // Image certification has no Matrix account yet; NSS itself is still available.
    await writeFile(join(fakeBin, 'getent'), '#!/bin/sh\nexit 2\n');
    await chmod(join(fakeBin, 'getent'), 0o755);
    for (const command of ['bash', 'chmod', 'install', 'mktemp', 'mv', 'rm', 'tr']) {
      await symlink(await goldenHostSystemCommand(command), join(fakeBin, command));
    }
    for (const command of [
      'add-apt-repository', 'apparmor_parser', 'aws', 'bwrap', 'cmatrix', 'curl', 'docker',
      'elixir', 'erl', 'file', 'git', 'nginx', 'openssl', 'psql', 'socat', 'sudo', 'unzip', 'zsh',
    ]) {
      await symlink(commands.trueBinary, join(fakeBin, command));
    }
    await chmod(fastPathPath, 0o755);

    await expect(execFileAsync(fastPathPath, [], {
      env: {
        ...process.env,
        MATRIX_GOLDEN_SNAPSHOT_ROOT: root,
        MATRIX_IMAGE_SOURCE: 'snapshot',
        MATRIX_IMAGE_VERSION: 'v2026.08.20-test',
        MATRIX_SNAPSHOT_SOURCE_VERSION: 'v2026.08.20-test',
        MATRIX_TARGET_BUNDLE_SHA256: 'd'.repeat(64),
        PATH: fakeBin,
      },
    })).resolves.toMatchObject({ stdout: '' });

    expect(await readFile(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'), 'utf8'))
      .toBe('version=1\n');

    await unlink(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'));
    await unlink(join(fakeBin, 'aws'));
    await expect(execFileAsync(fastPathPath, [], {
      env: {
        ...process.env,
        MATRIX_GOLDEN_SNAPSHOT_ROOT: root,
        MATRIX_IMAGE_SOURCE: 'snapshot',
        MATRIX_IMAGE_VERSION: 'v2026.08.20-test',
        MATRIX_SNAPSHOT_SOURCE_VERSION: 'v2026.08.20-test',
        MATRIX_TARGET_BUNDLE_SHA256: 'd'.repeat(64),
        PATH: fakeBin,
      },
    })).rejects.toMatchObject({ code: 1 });
  });

  it('rejects missing or symlinked fast-path evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-fast-path-evidence-'));
    const appDir = join(root, 'opt/matrix/app');
    await mkdir(appDir, { recursive: true });
    await writeFile(join(appDir, 'BUNDLE_VERSION'), 'v1\n');
    await writeFile(join(appDir, 'BUNDLE_SHA256'), `${'c'.repeat(64)}\n`);
    await writeFile(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'), 'version=1\n');
    await chmod(fastPathPath, 0o755);
    const env = {
      ...process.env,
      MATRIX_GOLDEN_SNAPSHOT_ROOT: root,
      MATRIX_IMAGE_SOURCE: 'snapshot',
      MATRIX_IMAGE_VERSION: 'v1',
      MATRIX_SNAPSHOT_SOURCE_VERSION: 'v1',
      MATRIX_TARGET_BUNDLE_SHA256: 'c'.repeat(64),
    };

    await expect(execFileAsync(fastPathPath, [], { env })).rejects.toMatchObject({ code: 1 });
    const externalMarker = join(root, 'external-marker');
    await writeFile(externalMarker, 'matrix-host-prerequisites-v1\n');
    await symlink(externalMarker, join(root, 'opt/matrix/golden-snapshot-system-ready'));
    await expect(execFileAsync(fastPathPath, [], { env })).rejects.toMatchObject({ code: 1 });

    await unlink(join(root, 'opt/matrix/golden-snapshot-system-ready'));
    await writeFile(join(root, 'opt/matrix/golden-snapshot-system-ready'), 'matrix-host-prerequisites-v1\n');
    await unlink(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'));
    const externalPrerequisites = join(root, 'external-prerequisites');
    await writeFile(externalPrerequisites, 'version=1\n');
    await symlink(externalPrerequisites, join(root, 'opt/matrix/HOST_PREREQUISITES_READY'));
    await expect(execFileAsync(fastPathPath, [], { env })).rejects.toMatchObject({ code: 1 });
  });

  it('removes every forbidden-state category from an isolated synthetic root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-sanitize-'));
    const forbidden = [
      'etc/matrix/platform.env',
      'var/lib/matrix/provisioning-complete',
      'home/matrix/home/conversations/secret.json',
      'home/matrix/.ssh/authorized_keys',
      'etc/ssh/ssh_host_ed25519_key',
      'etc/matrix/tls/server.key',
      'var/lib/systemd/random-seed',
      'var/lib/systemd/linger/matrix',
      'var/lib/cloud/instances/i-123/state',
      'var/lib/dhcp/dhclient.leases',
      'etc/netplan/50-cloud-init.yaml',
      'etc/netplan/90-provider-static.yaml',
      'etc/systemd/network/10-provider-static.network',
      'home/matrix/.bash_history',
      'home/matrix/.npmrc',
      'run/matrix/bootstrap-token',
      'var/lib/matrix/bootstrap-attestation.json',
      'var/lib/matrix-browser-bootstrap/receipt.json',
      'var/lib/matrix-browser-bootstrap/bootstrap.lock',
      'var/lib/docker/volumes/customer/_data/db',
      'var/log/matrix-builder.log',
      'var/crash/matrix-gateway.crash',
      'var/lib/systemd/coredump/core.matrix-gateway',
    ];
    for (const relative of forbidden) {
      const absolute = join(root, relative);
      await mkdir(join(absolute, '..'), { recursive: true });
      await writeFile(absolute, 'synthetic-secret');
    }
    await mkdir(join(root, 'etc/matrix'), { recursive: true });
    await writeFile(join(root, 'etc/matrix/golden-snapshot-builder'), '1');
    await mkdir(join(root, 'opt/matrix'), { recursive: true });
    await writeFile(join(root, 'opt/matrix/golden-snapshot-system-ready'), 'matrix-host-prerequisites-v1\n');
    await writeFile(join(root, 'etc/machine-id'), 'builder-machine-id\n');
    await chmod(sanitizePath, 0o755);

    await execFileAsync(sanitizePath, [], { env: { ...process.env, MATRIX_GOLDEN_SNAPSHOT_ROOT: root } });

    for (const relative of forbidden) {
      await expect(stat(join(root, relative))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await readFile(join(root, 'etc/machine-id'), 'utf8')).toBe('');
    const cloneNetworkFallback = await readFile(
      join(root, 'etc/systemd/network/99-matrix-golden-dhcp.network'),
      'utf8',
    );
    expect(cloneNetworkFallback).toBe([
      '[Match]',
      'Name=e*',
      '',
      '[Network]',
      'DHCP=ipv4',
      '',
    ].join('\n'));
    expect(cloneNetworkFallback).not.toMatch(/macaddress|addresses|set-name/i);
    await expect(stat(join(root, 'etc/netplan/60-matrix-golden-dhcp.yaml')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    const evidence = await readFile(join(root, 'var/lib/matrix/golden-snapshot-sanitized'), 'utf8');
    expect(evidence).toContain('sanitized=true');
    expect(evidence).toContain('clean:/etc/matrix');
    expect(evidence).toContain('clean:/var/lib/systemd/linger/matrix');
    expect(evidence).toContain('clean:/var/lib/docker/volumes');
    expect(evidence).toContain('clean:/etc/machine-id');
    expect(evidence).toContain('clean:/etc/netplan/50-cloud-init.yaml');
    expect(evidence).toContain('clean:/etc/netplan/provider-state');
    expect(evidence).toContain('clean:/etc/systemd/network/provider-state');
    expect(await readFile(join(root, 'opt/matrix/golden-snapshot-system-ready'), 'utf8'))
      .toBe('matrix-host-prerequisites-v1\n');
  });

  it('keeps the sanitized runtime state traversable under a restrictive builder umask', async () => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-sanitize-mode-'));
    await mkdir(join(root, 'etc/matrix'), { recursive: true });
    await writeFile(join(root, 'etc/matrix/golden-snapshot-builder'), '1');
    await chmod(sanitizePath, 0o755);

    await execFileAsync('bash', [
      '-c',
      'umask 077; exec "$1"',
      'matrix-golden-sanitize-mode',
      sanitizePath,
    ], { env: { ...process.env, MATRIX_GOLDEN_SNAPSHOT_ROOT: root } });

    const runtimeState = await stat(join(root, 'var/lib/matrix'));
    expect(runtimeState.mode & 0o777).toBe(0o755);
  });

  it('quiesces the lingering matrix user manager before removing snapshot state', async () => {
    const source = await readFile(sanitizePath, 'utf8');
    const disableLinger = source.indexOf('loginctl disable-linger matrix');
    const terminateUser = source.indexOf('loginctl terminate-user matrix');
    const stopUserManager = source.indexOf('systemctl stop "user@${matrix_uid}.service"');
    const verifyStopped = source.indexOf('pgrep -u matrix');
    const removeState = source.indexOf('for relative in "${remove_targets[@]}"; do');

    expect(disableLinger).toBeGreaterThan(-1);
    expect(terminateUser).toBeGreaterThan(disableLinger);
    expect(stopUserManager).toBeGreaterThan(terminateUser);
    expect(verifyStopped).toBeGreaterThan(stopUserManager);
    expect(removeState).toBeGreaterThan(verifyStopped);
    expect(source).toContain('timeout --kill-after=5 30 loginctl disable-linger matrix');
    expect(source).toContain('golden snapshot matrix user quiescence failed');
  });

  it('fails closed when a forbidden path survives and emits only coarse validation evidence', async () => {
    const source = await readFile(validatePath, 'utf8');
    const activationSource = await readFile(activatePath, 'utf8');
    expect(source).toContain('forbidden_state_absent');
    expect(source).toContain('exact_bundle');
    expect(source).toContain('unique_machine_id');
    expect(source).toContain('validationMachineIdSha256');
    expect(source).toContain('validationSshHostKeySha256');
    expect(source).toContain('"phase": "validated"');
    expect(source).toContain('"exactBundle"');
    expect(source).toContain('/opt/matrix/app/BUNDLE_SHA256');
    expect(source).toContain('fast_path_ready');
    expect(source).toContain('/opt/matrix/bin/matrix-golden-snapshot-fast-path');
    expect(source).not.toContain('json.load');
    expect(source).not.toContain('release_sha256');
    expect(source).not.toContain('cat /etc/matrix/platform.env');
    for (const forbiddenPath of [
      '/etc/matrix', '/opt/matrix/env', '/opt/matrix/config', '/opt/matrix/secrets',
      '/opt/matrix/tls', '/home/matrix/home', '/home/matrix/.hermes',
      '/home/matrix/.ssh', '/root/.ssh', '/home/matrix/.npmrc', '/root/.npmrc',
      '/var/lib/systemd/linger/matrix',
      '/var/lib/docker/volumes', '/var/lib/containerd', '/var/log/matrix',
      '/var/log/matrix-builder.log', '/var/crash', '/var/lib/systemd/coredump',
    ]) {
      expect(activationSource).toContain(forbiddenPath);
      expect(source).toContain(forbiddenPath);
    }
    expect(activationSource).toContain('matrix-golden-preactivation-clean');
    expect(activationSource).toContain('/etc/systemd/network/99-matrix-golden-dhcp.network');
    expect(activationSource).toContain('golden snapshot clone network fallback invalid');
    expect(source).toContain('required_clean_evidence');
    expect(source).toContain('fresh_legacy_links=(.hermes .config .cache .local)');
    expect(source).toContain('expected_target="/home/matrix/home/$legacy"');
    expect(source).toContain('readlink -f -- "$legacy_path"');
    for (const script of [activationSource, source]) {
      expect(script).toContain('crash_dump_dirs=(/var/crash /var/lib/systemd/coredump)');
      expect(script).toContain('find -P "$crash_dir" -mindepth 1 -print -quit');
    }
  });

  it('rejects a validation clone with baked matrix linger state before activation', async () => {
    const activationSource = await readFile(activatePath, 'utf8');
    const preflight = activationSource.indexOf('set_activation_stage activation_preflight_user_state');
    const lingerMarker = activationSource.indexOf('/var/lib/systemd/linger/matrix', preflight);
    const lingerState = activationSource.indexOf('loginctl show-user matrix --property=Linger --value');
    const userManager = activationSource.indexOf('systemctl is-active --quiet "user@${matrix_uid}.service"');
    const runtimeSetup = activationSource.indexOf('set_activation_stage activation_runtime_setup');

    expect(preflight).toBeGreaterThan(-1);
    expect(lingerState).toBeGreaterThan(preflight);
    expect(lingerMarker).toBeGreaterThan(preflight);
    expect(userManager).toBeGreaterThan(lingerState);
    expect(userManager).toBeGreaterThan(lingerMarker);
    expect(runtimeSetup).toBeGreaterThan(userManager);
    expect(activationSource).toContain('golden snapshot inherited matrix linger state found');
  });

  it('emits schema-valid sentinel digests when validation identity files are missing', async () => {
    const source = await readFile(validatePath, 'utf8');
    expect(source).toContain("invalid_identity_sha256='0000000000000000000000000000000000000000000000000000000000000000'");
    expect(source).toContain('machine_id_sha256="$invalid_identity_sha256"');
    expect(source).toContain('ssh_host_key_sha256="$invalid_identity_sha256"');
  });

  it('keeps builder inputs immutable and customer-free', async () => {
    const source = await readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8');
    const runCommands = source.slice(source.indexOf('runcmd:'));
    expect(runCommands).toContain('runcmd:\n  - |\n    set -eu');
    expect(runCommands.match(/^  - /gm)).toHaveLength(1);
    expect(runCommands.indexOf('sha256sum -c -')).toBeLessThan(runCommands.lastIndexOf("'{{callbackUrl}}'"));
    expect(runCommands).toContain('--retry-all-errors');
    expect(source).toContain('{{bundleVersion}}');
    expect(source).toContain('{{bundleSha256}}');
    expect(source).toContain('{{callbackToken}}');
    expect(source).not.toContain('authorization: Bearer {{callbackToken}}');
    expect(source).toContain('path: /run/matrix-golden-snapshot-callback-token');
    expect(source).not.toContain('path: /run/matrix/golden-snapshot-callback-token');
    expect(runCommands).toContain('callbackToken="$(cat /run/matrix-golden-snapshot-callback-token)"');
    expect(runCommands.indexOf('callbackToken="$(cat /run/matrix-golden-snapshot-callback-token)"'))
      .toBeLessThan(runCommands.indexOf('MATRIX_GOLDEN_SNAPSHOT_ROOT=/ /opt/matrix/bin/matrix-golden-snapshot-sanitize'));
    expect(runCommands).toContain('curl --config -');
    expect(runCommands).not.toContain('-H "authorization: Bearer $callbackToken"');
    expect(runCommands).toContain("'phase': 'failed'");
    expect(runCommands).toContain("'role': 'builder'");
    expect(runCommands).toContain("'stage': reported_stage");
    expect(runCommands).toContain("payload['serviceDiagnostics'] = diagnostics");
    expect(runCommands).toContain('/run/matrix-golden-service-diagnostics.json');
    expect(runCommands).toContain('trap reportFailure EXIT');
    expect(runCommands).not.toContain('trap reportFailure ERR');
    expect(runCommands).toContain("failureStage='activation'");
    expect(runCommands).toContain('/run/matrix-golden-activation-stage');
    expect(runCommands).toContain("activation_docker_start|activation_postgres_pull|activation_postgres_start|activation_postgres_ready|activation_services_start|activation_services_ready");
    expect(runCommands).toContain("failureStage='sanitization'");
    expect(runCommands).toContain("68) reportedStage='sanitization_callback_material'");
    expect(runCommands).toContain("69) reportedStage='sanitization_root_device'");
    expect(runCommands).toContain("70) reportedStage='sanitization_free_blocks'");
    expect(runCommands).toContain("71) reportedStage='sanitization_residue'");
    expect(runCommands).toContain("72) reportedStage='sanitization_scan_execution'");
    expect(runCommands).not.toContain('"error":');
    expect(source).toContain("permissions: '0600'");
    expect(source).toContain(
      'timeout --kill-after=30 1200 /opt/matrix/bin/matrix-golden-snapshot-activate builder',
    );
    expect(source).toContain('builderMachineIdSha256');
    expect(source).toContain('builderSshHostKeySha256');
    expect(source).toContain('/opt/matrix/bin/matrix-golden-service-diagnostics');
    expect(source).toContain("printf '%s\\n' '{{bundleVersion}}' >/opt/matrix/app/BUNDLE_VERSION");
    expect(source).toContain("printf '%s\\n' '{{bundleSha256}}' >/opt/matrix/app/BUNDLE_SHA256");
    expect(source).not.toContain('{{clerkUserId}}');
    expect(source).not.toContain('{{registrationToken}}');
  });

  it('captures bounded redacted systemd diagnostics before a failed activation callback', async () => {
    const [activation, builder, diagnosticsScript, buildScript] = await Promise.all([
      readFile(activatePath, 'utf8'),
      readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8'),
      readFile(serviceDiagnosticsPath, 'utf8'),
      readFile('scripts/build-host-bundle.sh', 'utf8'),
    ]);

    expect(activation).toContain('capture_service_diagnostics()');
    expect(activation).toContain('/opt/matrix/bin/matrix-golden-service-diagnostics');
    expect(diagnosticsScript).toContain("journalctl --unit \"$unit\"");
    expect(diagnosticsScript).toContain("--lines=40");
    expect(diagnosticsScript).toContain("line[:512]");
    expect(diagnosticsScript).toContain("'[REDACTED]'");
    expect(diagnosticsScript).toContain('matrix-golden-service-diagnostics.json');
    expect(builder).toContain("payload['serviceDiagnostics'] = diagnostics");
    expect(builder).not.toContain("payload['error']");
    expect(buildScript).toContain('$STAGE_DIR/bin/matrix-golden-service-diagnostics');
  });

  it.each(['matrix-gateway.service', 'matrix-terminal-runtime.service'])('redacts and bounds captured %s diagnostics with fake systemd output', async (unit) => {
    const root = await mkdtemp(join(tmpdir(), 'matrix-golden-diagnostics-'));
    const fakeBin = join(root, 'bin');
    await mkdir(fakeBin);
    await writeFile(join(fakeBin, 'systemctl'), `#!/usr/bin/env bash
cat <<'EOF'
LoadState=loaded
ActiveState=failed
SubState=failed
Result=exit-code
ConditionResult=yes
ExecMainCode=exited
ExecMainStatus=1
NRestarts=3
EOF
`);
    const secret = 'a'.repeat(64);
    await writeFile(join(fakeBin, 'journalctl'), `#!/usr/bin/env bash
for i in $(seq 1 45); do printf 'line-%s DATABASE_URL=postgresql://matrix:${secret}@127.0.0.1/matrix %0600d\\n' "$i" 0; done
`);
    await chmod(join(fakeBin, 'systemctl'), 0o755);
    await chmod(join(fakeBin, 'journalctl'), 0o755);
    await chmod(serviceDiagnosticsPath, 0o755);

    await execFileAsync(serviceDiagnosticsPath, [unit], {
      env: {
        ...process.env,
        MATRIX_GOLDEN_DIAGNOSTICS_ROOT: root,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      },
    });
    const diagnostics = JSON.parse(
      await readFile(join(root, 'matrix-golden-service-diagnostics.json'), 'utf8'),
    ) as { execMainStatus: number; nRestarts: number; journalTail: string[] };

    expect(diagnostics).toMatchObject({ execMainStatus: 1, nRestarts: 3 });
    expect(diagnostics.journalTail).toHaveLength(40);
    expect(diagnostics.journalTail.every((line) => line.length <= 512)).toBe(true);
    expect(diagnostics.journalTail.join('\n')).toContain('[REDACTED]');
    expect(diagnostics.journalTail.join('\n')).not.toContain(secret);
  });

  it('attributes terminal pre-start failure to terminal runtime even when gateway is active', async () => {
    const source = await readFile(activatePath, 'utf8');
    const functions = source.slice(source.indexOf('capture_activation_service_failure()'), source.indexOf('if [ "$mode" = validation ]'));
    const { stdout } = await execFileAsync('bash', ['-c', `
      set -euo pipefail
      systemctl() { [[ "$*" != *matrix-terminal-runtime.service* ]]; }
      set_activation_stage() { echo "stage=$1"; }
      capture_service_diagnostics() { echo "unit=$1"; }
      ${functions}
      capture_activation_service_failure
    `]);
    expect(stdout).toBe('stage=activation_terminal_runtime_ready\nunit=matrix-terminal-runtime.service\n');
    const [builder, platform] = await Promise.all([
      readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8'),
      readFile('packages/platform/src/golden-snapshot-service.ts', 'utf8'),
    ]);
    for (const callback of [builder, platform]) expect(callback).toContain('|activation_terminal_runtime_ready|');
  });

  it('bakes all clean-boot prerequisites before certifying a fast snapshot', async () => {
    const [source, activationSource, prerequisites, service] = await Promise.all([
      readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8'),
      readFile(activatePath, 'utf8'),
      readFile(prerequisitesPath, 'utf8'),
      readFile('packages/platform/src/golden-snapshot-service.ts', 'utf8'),
    ]);
    const prepare = source.indexOf('/opt/matrix/bin/matrix-prepare-host-prerequisites');
    const activation = source.indexOf('/opt/matrix/bin/matrix-golden-snapshot-activate builder');
    const normalizeOwnership = source.indexOf('chown -R root:matrix /opt/matrix/bin /opt/matrix/app /opt/matrix/runtime');
    const normalizeWrites = source.indexOf('chmod -R g+rwX /opt/matrix/app');
    const readiness = source.indexOf("printf '%s\\n' matrix-host-prerequisites-v1 >/opt/matrix/golden-snapshot-system-ready");

    for (const packageName of [
      'bubblewrap', 'build-essential', 'ca-certificates', 'cmatrix', 'curl', 'docker.io',
      'elixir', 'erlang-base', 'file', 'git', 'nginx', 'openssl',
      'procps', 'socat', 'sudo', 'unzip', 'zsh',
    ]) {
      expect(source).toMatch(new RegExp(`^  - ${packageName}$`, 'm'));
    }
    expect(prepare).toBeGreaterThan(-1);
    expect(prepare).toBeLessThan(activation);
    expect(prerequisites).toContain('HOST_PREREQUISITES_VERSION=1');
    expect(prerequisites).toContain('matrix_dir=/opt/matrix');
    expect(prerequisites).toContain('marker="$matrix_dir/HOST_PREREQUISITES_READY"');
    expect(prerequisites).toContain('timeout --kill-after=30 600 env DEBIAN_FRONTEND=noninteractive');
    expect(prerequisites).toContain('timeout --kill-after=30 120 add-apt-repository -y universe');
    expect(prerequisites).toContain('https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip');
    expect(prerequisites).toContain('--connect-timeout 10 --max-time 120');
    expect(prerequisites).not.toContain('$(dirname');
    expect(activationSource).toContain('/opt/matrix/HOST_PREREQUISITES_READY');
    expect(activationSource).toContain('matrix host prerequisites are not ready');
    expect(service).toContain("'host_prerequisites'");
    expect(source).toContain('command -v "$required_command" >/dev/null');
    expect(normalizeOwnership).toBeGreaterThan(activation);
    expect(normalizeWrites).toBeGreaterThan(normalizeOwnership);
    expect(readiness).toBeGreaterThan(normalizeWrites);
    expect(readiness).toBeGreaterThan(activation);
    const buildScript = await readFile('scripts/build-host-bundle.sh', 'utf8');
    expect(buildScript).toContain('matrix-golden-snapshot-fast-path');
    expect(buildScript).toContain('$STAGE_DIR/bin/matrix-prepare-host-prerequisites');
  });

  it('re-certifies host prerequisites after sanitation before requesting a snapshot', async () => {
    const source = await readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8');
    const sanitize = source.indexOf(
      'MATRIX_GOLDEN_SNAPSHOT_ROOT=/ /opt/matrix/bin/matrix-golden-snapshot-sanitize',
    );
    const certify = source.indexOf(
      '/opt/matrix/bin/matrix-prepare-host-prerequisites --certify-only',
      sanitize,
    );
    const callback = source.indexOf("curl --config - --fail --silent --show-error", certify);

    expect(sanitize).toBeGreaterThan(-1);
    expect(certify).toBeGreaterThan(sanitize);
    expect(callback).toBeGreaterThan(certify);
  });

  it('re-certifies an absent host marker before validation activation continues', async () => {
    const source = await readFile(activatePath, 'utf8');
    const validationBranch = source.indexOf('if [ "$mode" = validation ]; then');
    const preflight = source.indexOf(
      'set_activation_stage activation_preflight_host_prerequisites',
      validationBranch,
    );
    const missingMarker = source.indexOf(
      'if [ ! -e /opt/matrix/HOST_PREREQUISITES_READY ]',
      preflight,
    );
    const certify = source.indexOf(
      '/opt/matrix/bin/matrix-prepare-host-prerequisites --certify-only',
      missingMarker,
    );
    const malformedMarker = source.indexOf(
      'if [ ! -f /opt/matrix/HOST_PREREQUISITES_READY ]',
      certify,
    );

    expect(validationBranch).toBeGreaterThan(-1);
    expect(preflight).toBeGreaterThan(validationBranch);
    expect(missingMarker).toBeGreaterThan(preflight);
    expect(certify).toBeGreaterThan(missingMarker);
    expect(malformedMarker).toBeGreaterThan(certify);
  });

  it('certifies prerequisite evidence without package or network work', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'matrix-host-prerequisites-')));
    const fakeBin = join(root, 'bin');
    await mkdir(fakeBin, { recursive: true });
    // Certification precedes Matrix account activation, independently of the host's NSS.
    await writeFile(join(fakeBin, 'getent'), '#!/bin/sh\nexit 2\n');
    await chmod(join(fakeBin, 'getent'), 0o755);
    for (const command of [
      'add-apt-repository', 'apparmor_parser', 'aws', 'bwrap', 'cmatrix', 'curl', 'docker',
      'elixir', 'erl', 'file', 'git', 'nginx', 'openssl', 'psql', 'socat', 'sudo', 'unzip', 'zsh',
    ]) {
      await symlink(commands.trueBinary, join(fakeBin, command));
    }
    const fixturePath = join(root, 'matrix-prepare-host-prerequisites');
    await commands.copyPrerequisiteFixture(prerequisitesPath, fixturePath);
    await copyFile(sitesNginxHelperPath, join(root, 'matrix-configure-sites-nginx'));
    await chmod(fixturePath, 0o755);
    await chmod(join(root, 'matrix-configure-sites-nginx'), 0o755);

    await execFileAsync(fixturePath, ['--certify-only'], {
      env: {
        ...process.env,
        MATRIX_HOST_PREREQUISITES_ROOT: root,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
      },
    });

    expect(await readFile(join(root, 'opt/matrix/HOST_PREREQUISITES_READY'), 'utf8'))
      .toBe('version=1\n');
  });

  it('functionally certifies the baked AWS CLI before snapshot readiness and validation', async () => {
    const builder = await readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8');
    const validator = await readFile(validatePath, 'utf8');
    const awsExecution = builder.indexOf('/opt/matrix/bin/matrix-aws-cli-smoke');
    const readiness = builder.indexOf(
      "printf '%s\\n' matrix-host-prerequisites-v1 >/opt/matrix/golden-snapshot-system-ready",
    );

    expect(awsExecution).toBeGreaterThan(-1);
    expect(readiness).toBeGreaterThan(awsExecution);
    expect(validator).toContain('aws_cli_ready=false');
    expect(validator).toContain('/opt/matrix/bin/matrix-aws-cli-smoke');
    expect(validator).toContain('[ "$aws_cli_ready" = true ]');
  });

  it('certifies the baked AWS CLI through a credential-free S3-compatible boundary', async () => {
    const [builder, validator, smoke, buildScript] = await Promise.all([
      readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8'),
      readFile(validatePath, 'utf8'),
      readFile(awsCliSmokePath, 'utf8'),
      readFile('scripts/build-host-bundle.sh', 'utf8'),
    ]);

    expect(builder).toContain('/opt/matrix/bin/matrix-aws-cli-smoke');
    expect(validator).toContain('/opt/matrix/bin/matrix-aws-cli-smoke');
    expect(smoke).toContain('s3api head-object');
    expect(smoke).toContain('s3 cp');
    expect(smoke).toContain('endpoint="http://127.0.0.1:${port}"');
    expect(smoke).toContain('--endpoint-url "$endpoint"');
    expect(smoke).toContain('AWS_ACCESS_KEY_ID=matrix-golden-smoke');
    expect(smoke).toContain('timeout --preserve-status 20 aws');
    expect(buildScript).toContain('matrix-aws-cli-smoke');
  });

  it('defers final sanitation until after the builder cloud-final command exits', async () => {
    const source = await readFile('distro/customer-vps/golden-snapshot-builder-cloud-init.yaml', 'utf8');
    const activation = source.indexOf('/opt/matrix/bin/matrix-golden-snapshot-activate builder');
    const finalizer = source.indexOf("cat >/run/matrix-golden-finalize <<'MATRIX_GOLDEN_FINALIZER'");
    const finalizerEnd = source.indexOf('\n    MATRIX_GOLDEN_FINALIZER', finalizer);
    const unit = source.indexOf('cat >/run/systemd/system/matrix-golden-finalize.service');
    const unitEnd = source.indexOf('\n    MATRIX_GOLDEN_FINALIZER_UNIT', unit);
    const schedule = source.indexOf('systemctl start --no-block matrix-golden-finalize.service');
    const finalizerBody = source.slice(finalizer, finalizerEnd);
    const unitBody = source.slice(unit, unitEnd);

    expect(activation).toBeGreaterThan(-1);
    expect(finalizer).toBeGreaterThan(activation);
    expect(unit).toBeGreaterThan(finalizerEnd);
    expect(schedule).toBeGreaterThan(unitEnd);
    expect(finalizerBody).toContain('sleep 15');
    expect(finalizerBody.indexOf('sleep 15'))
      .toBeLessThan(finalizerBody.indexOf('cloud-final.service'));
    expect(finalizerBody).toContain('for _ in $(seq 1 120); do');
    expect(finalizerBody).toContain(
      'systemctl show --property=SubState --value cloud-final.service',
    );
    expect(finalizerBody).toContain('test "$cloudFinalSubState" = exited');
    expect(finalizerBody).not.toContain('cloud-init status --wait');
    expect(finalizerBody.indexOf('cloud-final.service'))
      .toBeLessThan(finalizerBody.indexOf('matrix-golden-snapshot-sanitize'));
    expect(finalizerBody).toContain("failureStage='cloud_final_wait'");
    expect(finalizerBody).toContain("failureStage='service_shutdown'");
    expect(finalizerBody).toContain("trap 'failureStage=finalizer_timeout; exit 73' TERM");
    expect(finalizerBody).toContain('matrix-golden-snapshot-sanitize');
    expect(finalizerBody).toContain("failureStage='callback_delivery'");
    expect(finalizerBody).toContain('shutdown -h now');
    expect(unitBody).toContain('After=cloud-final.service');
    expect(unitBody).toContain('KillMode=control-group');
    expect(unitBody).toContain('TimeoutStartSec=2500');
    expect(unitBody).toContain('ExecStart=/usr/bin/timeout --kill-after=90 2400 /usr/bin/env bash /run/matrix-golden-finalize');
    expect(source.slice(unitEnd, schedule)).toContain('systemctl daemon-reload');
    expect(source.slice(schedule)).toContain('failureArmed=0');
    expect(source).not.toContain('nohup timeout');
    expect(source).not.toContain('timeout --signal=KILL 1800 /run/matrix-golden-finalize');
    expect(source).not.toContain('systemd-run --unit=matrix-golden-finalize');
  });

  it('overwrites free blocks and scans the raw root device without secret command arguments', async () => {
    const source = await readFile(sanitizePath, 'utf8');
    expect(source).toContain('/run/matrix-golden-snapshot-scan-patterns');
    expect(source).toContain('findmnt -n -o SOURCE --target /');
    expect(source).toContain('dd if=/dev/zero');
    expect(source).toContain('No space left on device');
    expect(source).toContain('sync');
    expect(source).toContain('timeout --signal=KILL 600 grep -F -f "$patterns_file"');
    expect(source).not.toContain('grep -aF -f "$patterns_file" -- "$root_device"');
    expect(source).not.toContain('grep -aF -- "$callback_token"');
    expect(source).toContain('sensitive_targets=(');
    expect(source).toContain('var/lib/cloud');
    expect(source).toContain('var/lib/docker/volumes');
    expect(source).toContain('var/log/cloud-init-output.log');
    expect(source).toContain('for relative in "${sensitive_targets[@]}"; do');
    expect(source).toContain('sensitive_target="$(under_root "$relative")"');
    expect(source).toContain('find -P "$sensitive_target" -xdev -type f -print0');
    expect(source).not.toContain('find "$root" -xdev -type f -print0');
    expect(source).not.toContain('grep -alZF -f "$patterns_file"');
    expect(source).toContain('shred --iterations=1 --zero -- "$sensitive_file"');
    expect(source.indexOf('sensitive_targets=(')).toBeLessThan(source.indexOf('shred --iterations=1 --zero'));
    expect(source.indexOf('swapoff -a')).toBeLessThan(source.indexOf('shred --iterations=1 --zero'));
    expect(source.indexOf('dd if=/dev/zero')).toBeLessThan(source.indexOf('grep -F -f'));
    expect(source).toContain('0) echo "golden snapshot raw-device sanitation failed" >&2; exit 71');
    expect(source).toContain('*) echo "golden snapshot raw-device scan failed" >&2; exit 72');
  });

  it('overwrites ext4 runtime-reserved clusters and restores the exact reservation', async () => {
    const source = await readFile(sanitizePath, 'utf8');
    const locateRootDevice = source.indexOf('findmnt -n -r -o MAJ:MIN --target /');
    const locateExt4Control = source.indexOf('/sys/fs/ext4/$root_device_name/reserved_clusters');
    const saveReservation = source.indexOf('reserved_clusters_original="$(<"$reserved_clusters_file")"');
    const exposeReservation = source.indexOf('printf \'0\\n\' > "$reserved_clusters_file"');
    const fillFreeBlocks = source.indexOf('dd if=/dev/zero');
    const removeFill = source.indexOf('rm -f -- "$zero_fill"', fillFreeBlocks);
    const restoreReservation = source.indexOf('if ! restore_reserved_clusters; then', removeFill);

    expect(locateRootDevice).toBeGreaterThan(-1);
    expect(locateExt4Control).toBeGreaterThan(locateRootDevice);
    expect(saveReservation).toBeGreaterThan(locateExt4Control);
    expect(exposeReservation).toBeGreaterThan(saveReservation);
    expect(fillFreeBlocks).toBeGreaterThan(exposeReservation);
    expect(removeFill).toBeGreaterThan(fillFreeBlocks);
    expect(restoreReservation).toBeGreaterThan(removeFill);
    expect(source).toContain('reserved_clusters_changed=1');
    expect(source).toContain('restore_reserved_clusters');
    expect(source).toContain(
      'printf \'%s\\n\' "$reserved_clusters_original" > "$reserved_clusters_file"',
    );
    expect(source).not.toContain('/sys/fs/ext4/sda1/');
    expect(source).not.toContain('findmnt -n -o MAJ:MIN --target /');
  });

  it('restores the ext4 runtime reservation when sanitation is interrupted', async () => {
    const source = await readFile(sanitizePath, 'utf8');
    const exitCleanup = source.indexOf('trap cleanup_runtime_evidence EXIT');
    const signalExit = source.indexOf("trap 'exit 70' HUP INT TERM");
    const cleanupFunction = source.slice(
      source.indexOf('cleanup_runtime_evidence() {'),
      exitCleanup,
    );

    expect(exitCleanup).toBeGreaterThan(-1);
    expect(signalExit).toBeGreaterThan(exitCleanup);
    expect(cleanupFunction).toContain('restore_reserved_clusters');
  });

  it('uses one credential-free activation path for builders and validation clones', async () => {
    const source = await readFile(activatePath, 'utf8');
    expect(source).toContain('matrix-golden-validation');
    expect(source).toContain('systemctl daemon-reload');
    expect(source).toContain('matrix-gateway.service');
    expect(source).toContain('matrix-shell.service');
    expect(source).toContain('matrix-sync-agent.service');
    expect(source).toContain('matrix-golden-preactivation-clean');
    expect(source).toContain('activation_stage_file=/run/matrix-golden-activation-stage');
    expect(source).toContain('set_activation_stage activation_preflight_evidence');
    expect(source).toContain('set_activation_stage activation_preflight_forbidden_state');
    expect(source).toContain('set_activation_stage activation_preflight_runtime_state');
    expect(source).toContain('set_activation_stage activation_preflight_owner_state');
    expect(source).toContain('set_activation_stage activation_preflight_root_ssh_state');
    expect(source).toContain('set_activation_stage activation_preflight_root_local_state');
    expect(source).toContain('set_activation_stage activation_preflight_log_state');
    expect(source).toContain('set_activation_stage activation_preflight_cloud_init');
    expect(source).toContain('set_activation_stage activation_preflight_container_state');
    expect(source).toContain('set_activation_stage activation_docker_start');
    expect(source).toContain('set_activation_stage activation_postgres_pull');
    expect(source).toContain('set_activation_stage activation_services_start');
    expect(source).toContain('cloud-init query instance_id');
    expect(source).toContain('unexpected cloud-init instance state');
    expect(source).toContain('/root/.ssh');
    expect(source).toContain('[ ! -d /root/.ssh ]');
    expect(source).toContain('find -P /root/.ssh -mindepth 1 -maxdepth 1 ! -name authorized_keys -print -quit');
    expect(source).toContain('[ -s /root/.ssh/authorized_keys ]');
    expect(source).toContain('rm -f -- /root/.ssh/authorized_keys');
    expect(source).toContain('rmdir -- /root/.ssh');
    expect(source).not.toContain('PLATFORM_VERIFICATION_TOKEN');
    expect(source).not.toContain('R2_SECRET_ACCESS_KEY');
  });

  it('bounds the validation database image pull separately from container startup', async () => {
    const source = await readFile(activatePath, 'utf8');
    const pull = 'timeout --signal=KILL 300 docker pull postgres:16';
    const run = 'timeout --signal=KILL 60 docker run --pull=never -d --name matrix-golden-postgres';

    expect(source).toContain(pull);
    expect(source).toContain(run);
    expect(source.indexOf(pull)).toBeLessThan(source.indexOf(run));
    expect(source).not.toContain('docker run -d --name matrix-golden-postgres');
    expect(source).toContain('timeout --kill-after=30 120 systemctl enable --now docker.service');
    expect(source).toContain('timeout --kill-after=30 60 systemctl daemon-reload');
    expect(source).toContain(
      'timeout --kill-after=30 180 systemctl start matrix-restore.service matrix-terminal-runtime.service matrix-gateway.service matrix-shell.service matrix-sync-agent.service',
    );
  });

  it('makes the synthetic runtime home writable before service wrappers initialize user links', async () => {
    const source = await readFile(activatePath, 'utf8');
    const parentHome = 'install -d -o matrix -g matrix -m 0750 /home/matrix\n';
    const ownerDirectories = 'install -d -o matrix -g matrix -m 0750 /home/matrix/home /home/matrix/projects';

    expect(source).toContain(parentHome);
    expect(source.indexOf(parentHome)).toBeLessThan(source.indexOf(ownerDirectories));
  });

  it('restores matrix traversal access before starting synthetic services', async () => {
    const source = await readFile(activatePath, 'utf8');
    const matrixUser = source.indexOf(
      'id matrix >/dev/null 2>&1 || useradd --system --gid matrix --home-dir /home/matrix --shell /bin/bash matrix',
    );
    const accessibleWorkingDirectory = source.indexOf(
      'install -d -o root -g matrix -m 0770 /opt/matrix',
    );
    const serviceStart = source.indexOf('set_activation_stage activation_services_start');

    expect(matrixUser).toBeGreaterThan(-1);
    expect(accessibleWorkingDirectory).toBeGreaterThan(matrixUser);
    expect(accessibleWorkingDirectory).toBeLessThan(serviceStart);
  });

  it('installs activated user-systemd terminal prerequisites before starting the gateway', async () => {
    const source = await readFile(activatePath, 'utf8');
    const runtimeSetup = source.indexOf('set_activation_stage activation_terminal_runtime');
    const serviceStart = source.indexOf('set_activation_stage activation_services_start');

    expect(runtimeSetup).toBeGreaterThan(-1);
    expect(runtimeSetup).toBeLessThan(serviceStart);
    expect(source).toContain('/opt/matrix/app/TERMINAL_USER_SYSTEMD_ENABLED');
    expect(source).toContain('chown -R root:root /opt/matrix/terminal-runtime');
    expect(source).toContain('for unit in matrix-zellij@.service matrix-terminal.slice matrix-herdr-core.service; do');
    expect(source).toContain('"/opt/matrix/user-systemd/$unit"');
    expect(source).toContain('"/etc/systemd/user/$unit"');
    expect(source).toContain('timeout --kill-after=10 30 loginctl enable-linger matrix');
    expect(source).toContain('timeout --kill-after=10 30 systemctl start "user@${matrix_uid}.service"');
    expect(source).toContain('timeout --kill-after=10 30 runuser -u matrix');
    expect(source).toContain('systemctl --user daemon-reload');
    for (const stage of [
      'activation_gateway_ready',
      'activation_shell_ready',
      'activation_sync_agent_ready',
      'activation_gateway_health',
    ]) {
      expect(source).toContain(`set_activation_stage ${stage}`);
    }
  });

  it('regenerates clone identity and verifies the exact target digest before activation', async () => {
    const source = await readFile('distro/customer-vps/cloud-init.yaml', 'utf8');
    expect(source).toContain('systemd-machine-id-setup');
    expect(source).toContain('ssh-keygen -A');
    expect(source).toMatch(/if \[ "\$\{MATRIX_IMAGE_SOURCE:-clean_image\}" = "snapshot" \]; then[\s\S]*systemctl enable --now docker\.service containerd\.service[\s\S]*fi/);
    expect(source).toContain('MATRIX_TARGET_BUNDLE_SHA256={{targetBundleSha256}}');
    expect(source).toContain('&& MATRIX_IMAGE_SOURCE="$MATRIX_IMAGE_SOURCE" \\');
    expect(source).toContain('MATRIX_IMAGE_VERSION="$MATRIX_IMAGE_VERSION" \\');
    expect(source).toContain('MATRIX_SNAPSHOT_SOURCE_VERSION="$MATRIX_SNAPSHOT_SOURCE_VERSION" \\');
    expect(source).toContain('MATRIX_TARGET_BUNDLE_SHA256="$MATRIX_TARGET_BUNDLE_SHA256" \\');
    expect(source).toContain('target bundle provenance mismatch');
  });
});
