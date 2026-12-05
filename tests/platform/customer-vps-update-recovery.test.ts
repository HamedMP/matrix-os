import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SYNC_AGENT_PATH = 'distro/customer-vps/host-bin/matrix-sync-agent';
const RECOVERY_LIBRARY_PATH = 'distro/customer-vps/host-bin/matrix-sync-agent-recovery';

function syncAgentHarnessSource(): string {
  const root = process.cwd();
  const syncAgent = readFileSync(join(root, SYNC_AGENT_PATH), 'utf8');
  const recoveryLibrary = readFileSync(join(root, RECOVERY_LIBRARY_PATH), 'utf8');
  return syncAgent
    .slice(0, syncAgent.indexOf('# ── Main loop'))
    .replace('source /opt/matrix/env/host.env', ':')
    .replace(/# BEGIN update manifest library loader[\s\S]*?# END update manifest library loader/, () => readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-update-manifest'), 'utf8'))
    .replace(/# BEGIN update request rejection library loader[\s\S]*?# END update request rejection library loader/, () => readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-update-request-rejection'), 'utf8'))
    .replace(
      /# BEGIN update recovery library loader[\s\S]*?# END update recovery library loader/,
      () => recoveryLibrary,
    )
    .replace('readonly APP_DIR="/opt/matrix/app"', 'readonly APP_DIR="$TEST_ROOT/app"')
    .replace('readonly STAGING_DIR="/opt/matrix/staging"', 'readonly STAGING_DIR="$TEST_ROOT/staging"')
    .replace('readonly BIN_DIR="/opt/matrix/bin"', 'readonly BIN_DIR="$TEST_ROOT/bin"')
    .replace('readonly RELEASE_FILE="/opt/matrix/release.json"', 'readonly RELEASE_FILE="$TEST_ROOT/release.json"')
    .replace(
      'readonly RELEASE_ROLLBACK_FILE="/opt/matrix/release.json.rollback"',
      'readonly RELEASE_ROLLBACK_FILE="$TEST_ROOT/release.json.rollback"',
    )
    .replace(
      'readonly TERMINAL_RUNTIME_ROOT="/opt/matrix/terminal-runtime"',
      'readonly TERMINAL_RUNTIME_ROOT="$TEST_ROOT/terminal-runtime"',
    );
}

function runSyncAgentHarness(tempDir: string, invocation: string, env: Record<string, string> = {}) {
  // Keep the complete updater out of Linux's bounded command arguments.
  const script = join(tempDir, 'recovery.sh');
  writeFileSync(script, `${syncAgentHarnessSource()}\n${invocation}`);
  const result = spawnSync('bash', [script], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, TEST_ROOT: tempDir, ...env },
    timeout: 10_000,
  });
  if (result.error) throw result.error;
  return result;
}

function runInterruptedLegacyUpdateRecovery(options: {
  installedReleaseVersion: string;
  rollbackAppVersion: string;
  rollbackStatus?: number;
}) {
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-interrupted-update-'));
  const appDir = join(tempDir, 'app');
  const rollbackDir = `${appDir}.rollback`;
  const stagingDir = join(tempDir, 'staging');
  mkdirSync(appDir, { recursive: true });
  mkdirSync(rollbackDir, { recursive: true });
  mkdirSync(stagingDir, { recursive: true });
  writeFileSync(join(appDir, 'BUNDLE_VERSION'), 'v2026.09.11-pr-test\n');
  writeFileSync(join(rollbackDir, 'BUNDLE_VERSION'), `${options.rollbackAppVersion}\n`);
  writeFileSync(
    join(tempDir, 'release.json'),
    `${JSON.stringify({ version: options.installedReleaseVersion })}\n`,
  );
  writeFileSync(join(stagingDir, 'update-phase'), 'health\n');

  const invocation = `
do_rollback() { printf 'rollback:%s\\n' "${'$'}{1:-true}"; return "${'$'}{ROLLBACK_STATUS:-0}"; }
write_update_error() { printf 'error:%s:%s\\n' "${'$'}1" "${'$'}{3:-}"; }
recover_interrupted_update
`;

  try {
    return runSyncAgentHarness(tempDir, invocation, { ROLLBACK_STATUS: String(options.rollbackStatus ?? 0) });
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runLegacyManualRollback() {
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-manual-rollback-'));
  const appDir = join(tempDir, 'app');
  const rollbackDir = `${appDir}.rollback`;
  mkdirSync(appDir, { recursive: true });
  mkdirSync(rollbackDir, { recursive: true });
  mkdirSync(join(tempDir, 'staging'), { recursive: true });
  writeFileSync(join(appDir, 'BUNDLE_VERSION'), 'v2026.09.11-pr-test\n');
  writeFileSync(join(rollbackDir, 'BUNDLE_VERSION'), 'v2026.09.08-1195\n');
  writeFileSync(
    join(tempDir, 'release.json'),
    `${JSON.stringify({ version: 'v2026.09.08-1195' })}\n`,
  );
  const invocation = `
stop_runtime_services() { :; }
activate_terminal_runtime_generation() { :; }
cleanup_terminal_runtime_generations() { :; }
sudo() {
  case "${'$'}1" in
    chown|systemctl) return 0 ;;
    *) "${'$'}@" ;;
  esac
}
curl() { :; }
do_rollback true
printf 'active-version:'
current_version
`;

  try {
    return runSyncAgentHarness(tempDir, invocation);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runNginxHttpsCheck(invocation: string, env: Record<string, string>) {
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-nginx-https-'));
  mkdirSync(join(tempDir, 'staging', 'update-transaction'), { recursive: true });
  // Only the nginx probe can fail; the gateway health URL always answers.
  const stubs = `
curl() {
  case "${'$'}*" in *https://127.0.0.1/health*) [ -e "${'$'}TEST_ROOT/https-up" ] ;; *) return 0 ;; esac
}
sleep() { :; }
`;
  try {
    return runSyncAgentHarness(tempDir, `${stubs}\n${invocation}`, env);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('customer HTTPS during host updates', () => {
  // Faults: an update or rollback committed while customer HTTPS through nginx is
  // down, and an nginx that was off before the update made a requirement.
  const check = `
touch "${'$'}TEST_ROOT/https-up"
[ "${'$'}BEFORE" = up ] || rm -f "${'$'}TEST_ROOT/https-up"
record_nginx_https_baseline
[ "${'$'}AFTER" = up ] && touch "${'$'}TEST_ROOT/https-up" || rm -f "${'$'}TEST_ROOT/https-up"
if nginx_https_is_healthy; then echo healthy; else echo unhealthy; fi
`;

  it.each([
    ['up', 'up', 'healthy'],
    ['up', 'down', 'unhealthy'],
    ['down', 'down', 'healthy'],
  ])('nginx %s before and %s after the update is %s', (before, after, expected) => {
    const result = runNginxHttpsCheck(check, { BEFORE: before, AFTER: after });
    expect(result.stdout.trim().split('\n').at(-1), result.stderr).toBe(expected);
  });

  it('requires HTTPS in the update health check', () => {
    const syncAgent = readFileSync(join(process.cwd(), SYNC_AGENT_PATH), 'utf8');
    expect(syncAgent).toMatch(/record_nginx_https_baseline \|\| return 1/);
    const loop = syncAgent.match(/https_failed=false\n\s+if terminal_runtime_is_healthy; then\n\s+nginx_https_is_healthy && \{ healthy=true; break; \}\n\s+https_failed=true/);
    expect(loop).not.toBeNull();
    // An HTTPS failure is reported as one, not as a terminal runtime failure.
    expect(syncAgent.indexOf('if [ "$https_failed" = true ]; then')).toBeGreaterThan(-1);
    expect(syncAgent.indexOf('if [ "$https_failed" = true ]; then')).toBeLessThan(syncAgent.indexOf('log "ERROR: terminal runtime health check failed'));
  });

  it('does not report a rollback healthy while HTTPS stays down', () => {
    const rollback = `
mkdir -p "${'$'}TEST_ROOT/app" "${'$'}TEST_ROOT/app.rollback"
echo v2 >"${'$'}TEST_ROOT/app/BUNDLE_VERSION"; echo v1 >"${'$'}TEST_ROOT/app.rollback/BUNDLE_VERSION"
echo '{"version":"v1"}' >"${'$'}TEST_ROOT/release.json"
: >"${'$'}TEST_ROOT/staging/update-transaction/nginx-https"
stop_runtime_services() { :; }
restore_update_transaction() { :; }
activate_terminal_runtime_generation() { :; }
cleanup_terminal_runtime_generations() { :; }
resume_symphony_after_update() { :; }
restore_retired_symphony_after_rollback() { :; }
clear_retired_symphony_rollback_after_rollback() { :; }
finish_confirmed_update_transaction() { echo committed; }
sudo() { case "${'$'}1" in chown|systemctl) return 0 ;; *) "${'$'}@" ;; esac; }
[ "${'$'}HTTPS" = up ] && touch "${'$'}TEST_ROOT/https-up"
do_rollback true; echo "status=${'$'}?"
`;
    const down = runNginxHttpsCheck(rollback, { HTTPS: 'down' });
    expect(down.stdout, down.stderr).not.toContain('committed');
    expect(down.stdout).not.toContain('status=0');
    const up = runNginxHttpsCheck(rollback, { HTTPS: 'up' });
    expect(up.stdout, up.stderr).toContain('committed');
  });

  it('starts an nginx that served HTTPS before the update when the rollback finds it stopped', () => {
    const rollback = `
mkdir -p "${'$'}TEST_ROOT/app" "${'$'}TEST_ROOT/app.rollback"
echo v2 >"${'$'}TEST_ROOT/app/BUNDLE_VERSION"; echo v1 >"${'$'}TEST_ROOT/app.rollback/BUNDLE_VERSION"
echo '{"version":"v1"}' >"${'$'}TEST_ROOT/release.json"
[ "${'$'}BEFORE" = up ] && : >"${'$'}TEST_ROOT/staging/update-transaction/nginx-https"
stop_runtime_services() { :; }
restore_update_transaction() { :; }
activate_terminal_runtime_generation() { :; }
cleanup_terminal_runtime_generations() { :; }
resume_symphony_after_update() { :; }
restore_retired_symphony_after_rollback() { :; }
clear_retired_symphony_rollback_after_rollback() { :; }
finish_confirmed_update_transaction() { echo committed; }
sudo() {
  case "${'$'}1 ${'$'}2 ${'$'}3" in
    "systemctl start nginx") echo started-nginx; touch "${'$'}TEST_ROOT/https-up" ;;
    chown*|systemctl*) return 0 ;;
    *) "${'$'}@" ;;
  esac
}
do_rollback true; echo "status=${'$'}?"
`;
    const before = runNginxHttpsCheck(rollback, { BEFORE: 'up' });
    expect(before.stdout, before.stderr).toContain('started-nginx');
    expect(before.stdout).toContain('committed');
    const off = runNginxHttpsCheck(rollback, { BEFORE: 'down' });
    expect(off.stdout, off.stderr).not.toContain('started-nginx');
    expect(off.stdout).toContain('committed');
  });
});

describe('customer VPS update recovery', () => {
  it('keeps recovery and rollback behavior in a focused sourced library', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, SYNC_AGENT_PATH), 'utf8');
    const recoveryLibrary = readFileSync(join(root, RECOVERY_LIBRARY_PATH), 'utf8');
    const buildScript = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');

    expect(syncAgent).toContain('source "$BIN_DIR/matrix-sync-agent-recovery"');
    expect(syncAgent).not.toContain('recover_interrupted_update() {');
    expect(recoveryLibrary).toContain('recover_interrupted_update() {');
    expect(recoveryLibrary).toContain('do_rollback() {');
    expect(recoveryLibrary).toContain('sudo mv "$APP_DIR" "$failed_dir/app" || return 1');
    expect(recoveryLibrary).toContain('sudo mv "$APP_DIR.rollback" "$APP_DIR"');
    expect(buildScript).toContain('scripts/inline-sync-agent-recovery.mjs"');
  });

  it('inlines recovery into the shipped agent so legacy helper installation stays self-contained', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, SYNC_AGENT_PATH), 'utf8');
    const recoveryLibrary = readFileSync(join(root, RECOVERY_LIBRARY_PATH), 'utf8');
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-recovery-inline-'));
    const stagedAgent = join(tempDir, 'matrix-sync-agent');
    const stagedLibrary = join(tempDir, 'matrix-sync-agent-recovery');
    writeFileSync(stagedAgent, syncAgent);
    writeFileSync(stagedLibrary, recoveryLibrary);

    try {
      const inline = spawnSync('node', [
        join(root, 'scripts/inline-sync-agent-recovery.mjs'),
        stagedAgent,
        stagedLibrary,
        join(root, "distro/customer-vps/host-bin/matrix-update-manifest"),
        join(root, "distro/customer-vps/host-bin/matrix-update-request-rejection"),
      ], {
        cwd: root,
        encoding: 'utf8',
      });
      expect(inline.status, inline.stderr || inline.stdout).toBe(0);
      const staged = readFileSync(stagedAgent, 'utf8');
      expect(staged).toContain('recover_interrupted_update() {');
      expect(staged).toContain('load_trusted_apply_manifest() {');
      expect(staged).toContain('reject_unchanged_update_request() {');
      expect(staged).not.toContain('source "$BIN_DIR/matrix-update-manifest"');
      expect(staged).not.toContain('source "$BIN_DIR/matrix-update-request-rejection"');
      expect(staged).not.toContain('source "$BIN_DIR/matrix-sync-agent-recovery"');
      const syntax = spawnSync('bash', ['-n', stagedAgent], { encoding: 'utf8' });
      expect(syntax.status, syntax.stderr || syntax.stdout).toBe(0);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('rolls back an interrupted legacy update when installed metadata identifies the rollback app', () => {
    const result = runInterruptedLegacyUpdateRecovery({
      installedReleaseVersion: 'v2026.09.08-1195',
      rollbackAppVersion: 'v2026.09.08-1195',
    });

    expect(result.status, result.error?.message || result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('rollback:false');
    expect(result.stdout).toContain('error:apply_interrupted:v2026.09.11-pr-test');
  });

  it('fails closed when interrupted legacy update metadata does not identify the rollback app', () => {
    const result = runInterruptedLegacyUpdateRecovery({
      installedReleaseVersion: 'v2026.09.07-unrelated',
      rollbackAppVersion: 'v2026.09.08-1195',
    });

    expect(result.status, result.error?.message || result.stderr || result.stdout).toBe(0);
    expect(result.stdout).not.toContain('rollback:');
    expect(result.stdout).toContain('error:post_install_rollback_failed:v2026.09.11-pr-test');
  });

  it('persists a bounded recovery error when interrupted legacy rollback fails', () => {
    const result = runInterruptedLegacyUpdateRecovery({
      installedReleaseVersion: 'v2026.09.08-1195',
      rollbackAppVersion: 'v2026.09.08-1195',
      rollbackStatus: 1,
    });

    expect(result.status, result.error?.message || result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('rollback:false');
    expect(result.stdout).toContain('error:post_install_rollback_failed:v2026.09.11-pr-test');
  });

  it('allows manual rollback when current release metadata identifies the rollback app', () => {
    const result = runLegacyManualRollback();

    expect(result.status, result.error?.message || result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('Installed release metadata already identifies the rollback app');
    expect(result.stdout).toContain('active-version:v2026.09.08-1195');
  });
});
