import { describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { CODEX_VERIFIED_VERSION } from '../../packages/contracts/src/index.js';

function sha256(content: string) {
  return createHash('sha256').update(content).digest('hex');
}

function runDevBundleGate(env: Record<string, string>) {
  const root = process.cwd();
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-dev-bundle-gate-'));
  const outputPath = join(tempDir, 'github-output');

  try {
    const result = spawnSync('bash', [join(root, 'scripts/ci/dev-bundle-gate.sh')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputPath,
        ...env,
      },
    });

    expect(result.status, result.stderr || result.stdout).toBe(0);

    return {
      output: readFileSync(outputPath, 'utf8'),
      stdout: result.stdout,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runHostBundlePreflight(env: Record<string, string>) {
  const root = process.cwd();
  const childEnv = { ...process.env };
  delete childEnv.HOST_BUNDLE_ZELLIJ_VERSION;
  delete childEnv.HOST_BUNDLE_ZELLIJ_BINARY_SHA256;

  return spawnSync('bash', [join(root, 'scripts/build-host-bundle.sh')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...childEnv, ...env },
    timeout: 2_000,
  });
}

function compareSyncAgentVersions(candidate: string, current: string): string {
  const root = process.cwd();
  const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
  const functionSource = syncAgent.match(/compare_host_bundle_versions\(\) \{[\s\S]*?\n\}/)?.[0];
  expect(functionSource).toBeDefined();
  const result = spawnSync('bash', ['-c', `${functionSource}\ncompare_host_bundle_versions "$1" "$2"`, 'version-test', candidate, current], {
    cwd: root,
    encoding: 'utf8',
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return result.stdout.trim();
}

function extractSyncAgentFunction(name: string): string {
  const root = process.cwd();
  const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
  const functionSource = syncAgent.match(new RegExp(`${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))?.[0];
  expect(functionSource).toBeDefined();
  return functionSource!;
}

function runSyncAgentFunction(source: string, invocation: string, setup: string) {
  return spawnSync('bash', ['-c', `${setup}\n${source}\n${invocation}`], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
}

describe('customer VPS host bundle', () => {
  it('builds on the customer Ubuntu ABI and checks the staged native payload before publish', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');
    const buildJob = workflow.split('\n  build:\n')[1]?.split(/\n  [a-z][a-z-]*:\n/)[0];
    expect(buildJob).toBeDefined();
    expect(buildJob).toMatch(/^    runs-on: ubuntu-24\.04$/m);

    const script = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');
    const stageCopy = script.indexOf('cp -a "$ROOT_DIR/node_modules" "$STAGE_DIR/app/node_modules"');
    const nativeCheck = script.indexOf('verify-host-native-abi.mjs');
    const bundlePack = script.indexOf('tar -C "$STAGE_DIR" -czf "$DIST_DIR/$BUNDLE_NAME"');
    expect(nativeCheck).toBeGreaterThan(stageCopy);
    expect(bundlePack).toBeGreaterThan(nativeCheck);
  });

  it('build script packages the systemd entrypoint binaries', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');

    expect(script).toContain('matrix-host-bundle.tar.gz');
    expect(script).toContain('matrix-gateway');
    expect(script).toContain('matrix-register-vps');
    expect(script).toContain('matrix-shell');
    expect(script).toContain('matrix-code');
    expect(script).toContain('matrix-sync-agent');
    expect(script).toContain('chmod 0755 "$STAGE_DIR/bin/matrix-status"');
    expect(script).toContain('sha256sum');
    expect(script).toContain("pnpm --filter '@matrix-os/gateway' rebuild node-pty");
    expect(script).toContain('scripts/build-default-apps.mjs');
    expect(script).toContain('generateTemplateManifest');
    expect(script).toContain('home/.template-manifest.json');
    expect(script).toContain('scripts/reset-shipped-icons.mjs');
    expect(script).toContain('scripts/sync-matrix-agent-skills.sh');
    expect(script).toContain('scripts/host-bundle-release.mjs" write-release');
    expect(script).toContain('HOST_BUNDLE_INCREMENTAL_EXCLUDE_PREFIXES="${HOST_BUNDLE_INCREMENTAL_EXCLUDE_PREFIXES:-node_modules/}"');
    expect(script).toContain('scripts/host-bundle-incremental-manifest.mjs" "$STAGE_DIR/app" "$STAGE_DIR/incremental-manifest.json" "$DIST_DIR/objects"');
    expect(script).toContain('scripts/host-bundle-release.mjs" write-manifest');
    expect(script).toContain(
      'bin app runtime systemd user-systemd terminal-runtime release.json incremental-manifest.json',
    );
    expect(script).toContain('manifest.json');
    expect(script).toContain('release.json');
    expect(script).toContain('incremental-manifest.json');
    expect(script).toContain('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:?set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY before building the customer host bundle');
    expect(script).toContain('GH_VERSION="${HOST_BUNDLE_GH_VERSION:-2.86.0}"');
    expect(script).toContain('GH_URL="https://github.com/cli/cli/releases/download/v${GH_VERSION}/${GH_ARCHIVE}"');
    expect(script).toContain('install -m 0755 "$DIST_DIR/$GH_DIST/bin/gh" "$STAGE_DIR/runtime/node/bin/gh"');
    expect(script).toContain('install -m 0755 "$DIST_DIR/$GH_DIST/bin/gh" "$STAGE_DIR/app/node_modules/.bin/gh"');
    expect(script).toContain('chmod 0755 "$STAGE_DIR/bin/matrix-owner-env" "$STAGE_DIR/bin/matrix-gateway"');
    expect(script).toContain('chmod 0755 "$STAGE_DIR/bin/matrix-configure-platform-speech.py"');
    expect(existsSync(join(root, 'distro/customer-vps/host-bin/matrix-configure-platform-speech.py'))).toBe(true);
    expect(script).toContain('tar -xzf "$scratch/$ZELLIJ_ARCHIVE" -C "$scratch" zellij');
    expect(script).toContain('mv -fT -- "$candidate" "$STAGE_DIR/bin/zellij"');
    expect(script).toContain('rm -rf "$STAGE_DIR/app/shell/.next/cache" "$STAGE_DIR/app/shell/e2e" "$STAGE_DIR/app/shell/node_modules"');
    expect(script).toContain('find "$STAGE_DIR/app/home" -type d -name node_modules -prune -exec rm -rf {} +');
    expect(script).toContain('matrix-update');
    expect(script).toContain('cp -a "$ROOT_DIR/distro/customer-vps/systemd/." "$STAGE_DIR/systemd/"');
    expect(script).toContain('matrix-messaging-health');
    expect(script).toContain('"$STAGE_DIR/runtime/node/bin/gh"');
    expect(script).toContain('bin app runtime systemd user-systemd terminal-runtime release.json');
  });

  it('pins, verifies, smoke-tests, and packages the configured Zellij binary', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');
    const smoke = readFileSync(join(root, 'scripts/smoke-zellij-host-query.mjs'), 'utf8');

    expect(script).toContain('ZELLIJ_VERSION="${HOST_BUNDLE_ZELLIJ_VERSION:-0.44.3}"');
    expect(script).toContain(
      'ZELLIJ_BINARY_SHA256="${HOST_BUNDLE_ZELLIJ_BINARY_SHA256:-397481870c4fc3bae646cd7613cde3a1cebdc204558a6cb9a7c603d4c852fc90}"',
    );
    expect(script).toContain('HOST_BUNDLE_ZELLIJ_VERSION and HOST_BUNDLE_ZELLIJ_BINARY_SHA256 must be set together');
    expect(script).toContain('[[ ! "$ZELLIJ_BINARY_SHA256" =~ ^[0-9a-f]{64}$ ]]');
    expect(script).toContain('if [ -L "$candidate" ] || [ ! -f "$candidate" ]; then');
    expect(script).toContain("printf '%s  %s\\n' \"$ZELLIJ_BINARY_SHA256\" \"$candidate\" | sha256sum -c -");
    expect(script).toContain('version="$("$candidate" --version)"');
    expect(script).toContain('[ "$version" = "zellij $ZELLIJ_VERSION" ]');
    expect(script).toContain(
      'timeout --signal=KILL 15s node "$ROOT_DIR/scripts/smoke-zellij-host-query.mjs" "$STAGE_DIR/bin/zellij"',
    );
    expect(script).toContain(
      'node --import tsx "$ROOT_DIR/scripts/smoke-zellij-session-config.ts" "$STAGE_DIR/bin/zellij"',
    );
    expect(script).toContain('chmod 0755 "$candidate"');
    expect(script).toContain(
      'tar -C "$STAGE_DIR" -czf "$DIST_DIR/$BUNDLE_NAME" bin app runtime systemd user-systemd terminal-runtime release.json incremental-manifest.json',
    );
    expect(smoke).toContain('import { spawn } from "node-pty"');
    expect(smoke).toContain('const TEST_TIMEOUT_MS = 10_000');
    expect(smoke).toContain('const OLD_HOST_QUERY_TIMEOUT_MS = 500');
    expect(smoke).toContain('const HOST_REPLY_DELAY_MS = OLD_HOST_QUERY_TIMEOUT_MS + 250');
    expect(smoke).toContain('const maxInputBytes = 64 * 1024');
    expect(smoke).toContain('mkdtemp(join(tmpdir(), "mzq-"))');
    expect(smoke).toContain('XDG_CACHE_HOME: cacheDir');
    expect(smoke).toContain('await rm(testRoot, { recursive: true, force: true })');

    const regularFileCheck = script.indexOf('if [ -L "$candidate" ] || [ ! -f "$candidate" ]; then');
    const digestCheck = script.indexOf("printf '%s  %s\\n' \"$ZELLIJ_BINARY_SHA256\" \"$candidate\" | sha256sum -c -");
    const permissionChange = script.indexOf('chmod 0755 "$candidate"');
    expect(regularFileCheck).toBeGreaterThan(-1);
    expect(digestCheck).toBeGreaterThan(regularFileCheck);
    expect(permissionChange).toBeGreaterThan(digestCheck);
  });

  it.each(['checksum', 'version'] as const)('retains the staged binary if the replacement %s fails verification', (fault) => {
    const root = mkdtempSync(join(tmpdir(), 'zellij-stage-'));
    try {
      const bin = join(root, 'stage/bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'zellij'), 'previous build');
      const binary = '#!/bin/sh\necho "zellij 1.2.2"\n';
      writeFileSync(join(root, 'zellij'), binary, { mode: 0o755 });
      const archive = join(root, 'fixture.tgz');
      expect(spawnSync('tar', ['czf', archive, '-C', root, 'zellij']).status).toBe(0);
      writeFileSync(join(root, 'curl'), '#!/bin/sh\nfor dest do :; done\ncp "$FIXTURE_ARCHIVE" "$dest"\n', { mode: 0o755 });
      const result = spawnSync('bash', ['scripts/build-host-bundle.sh', '--stage-zellij'], {
        encoding: 'utf8', env: { ...process.env, HOST_BUNDLE_DIST_DIR: root,
          HOST_BUNDLE_ZELLIJ_VERSION: '1.2.3', HOST_BUNDLE_ZELLIJ_BINARY_SHA256: fault === 'version' ? sha256(binary) : '0'.repeat(64),
          PATH: root + ':' + process.env.PATH, FIXTURE_ARCHIVE: archive },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(fault);
      expect(readFileSync(join(bin, 'zellij'), 'utf8')).toBe('previous build');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('fails closed before building when Zellij overrides are unpaired or malformed', () => {
    const versionOnly = runHostBundlePreflight({
      HOST_BUNDLE_ZELLIJ_VERSION: '0.44.3',
    });
    expect(versionOnly.status).toBe(1);
    expect(versionOnly.stderr).toContain(
      'HOST_BUNDLE_ZELLIJ_VERSION and HOST_BUNDLE_ZELLIJ_BINARY_SHA256 must be set together',
    );

    const digestOnly = runHostBundlePreflight({
      HOST_BUNDLE_ZELLIJ_BINARY_SHA256: 'a'.repeat(64),
    });
    expect(digestOnly.status).toBe(1);
    expect(digestOnly.stderr).toContain(
      'HOST_BUNDLE_ZELLIJ_VERSION and HOST_BUNDLE_ZELLIJ_BINARY_SHA256 must be set together',
    );

    const malformedDigest = runHostBundlePreflight({
      HOST_BUNDLE_ZELLIJ_VERSION: '0.44.3',
      HOST_BUNDLE_ZELLIJ_BINARY_SHA256: '../not-a-digest',
    });
    expect(malformedDigest.status).toBe(1);
    expect(malformedDigest.stderr).toContain(
      'HOST_BUNDLE_ZELLIJ_BINARY_SHA256 must be a lowercase 64-character SHA-256',
    );
  });

  it('host bundle defers heavy optional tools to selectable boot-time packs', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');
    const installer = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-install-tool-pack'), 'utf8');
    const hermesInstaller = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-install-hermes'), 'utf8');
    const ownerEnv = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-owner-env'), 'utf8');
    const gateway = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-gateway'), 'utf8');
    const shell = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-shell'), 'utf8');
    const code = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-code'), 'utf8');

    expect(script).toContain('matrix-install-tool-pack');
    expect(script).toContain('matrix-owner-env');
    expect(hermesInstaller).toContain('setpriv --reuid "$MATRIX_RUNTIME_USER"');
    expect(installer).toContain('setpriv --reuid "$MATRIX_RUNTIME_USER"');
    expect(script).not.toContain('curl --fail --location --max-time 180 "$CODE_SERVER_URL"');
    expect(script).not.toContain('tar -xzf "$DIST_DIR/$CODE_SERVER_ARCHIVE"');
    expect(script).not.toContain('"$STAGE_DIR/runtime/node/bin/npm" install -g --prefix "$STAGE_DIR/runtime/node"');
    expect(installer).toContain('install_coding_agents()');
    expect(installer).toContain('finish_agent_install()');
    expect(installer).toContain('reconcile_agent_npm_prefix()');
    expect(hermesInstaller).toContain('$MATRIX_APP_DIR/scripts/reconcile-agent-npm-prefix.mjs');
    expect(script).toContain('\"$ROOT_DIR/scripts/reconcile-agent-npm-prefix.mjs\"');
    expect(script).not.toContain('$STAGE_DIR/runtime/node/etc/npmrc');
    expect(installer).toContain('install_code_server()');
    expect(installer).toContain('install_hermes()');
    expect(installer).toContain('"@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"');
    expect(installer).toContain(`CODEX_VERSION="${CODEX_VERIFIED_VERSION}"`);
    expect(installer).toContain('"@openai/codex@${CODEX_VERSION}"');
    expect(installer).toContain('OPENCODE_AI_VERSION="${OPENCODE_AI_VERSION:-latest}"');
    expect(installer).toContain('PI_CODING_AGENT_VERSION="${PI_CODING_AGENT_VERSION:-1.6.0}"');
    expect(installer).toContain('"opencode-ai@${OPENCODE_AI_VERSION}"');
    expect(installer).toContain('run_npm_install()');
    expect(installer).toContain('run_as_root()');
    expect(installer).toContain('[ -x "$MATRIX_RUNTIME_DIR/code-server/bin/code-server" ]');
    expect(installer).not.toContain('command -v code-server >/dev/null 2>&1');
    expect(installer).toContain('run_as_root rm -rf "$MATRIX_RUNTIME_DIR/code-server"');
    expect(installer).toContain('run_as_root mv "$tmp_dir/$CODE_SERVER_DIST" "$MATRIX_RUNTIME_DIR/code-server"');
    expect(installer).not.toContain('sudo rm -rf "$MATRIX_RUNTIME_DIR/code-server"');
    expect(installer).toContain('resolve_runtime_user()');
    expect(installer).toContain('runtime user ${MATRIX_RUNTIME_USER} not found; using current user ${current_user}');
    expect(installer).toContain('run_as_matrix "$timeout_bin" 900 "$NODE_PREFIX/bin/npm" "$@"');
    expect(installer).toContain('run_npm_install install -g --ignore-scripts --prefix "$NODE_PREFIX"');
    expect(installer).toContain('"@earendil-works/pi-coding-agent@${PI_CODING_AGENT_VERSION}"');
    expect(installer).toContain('node_prefix_chmod()');
    expect(installer).toContain('if ! command -v flock >/dev/null 2>&1; then');
    expect(installer).toContain('install_claude_code_package()');
    expect(installer).toContain('install_codex_package()');
    expect(installer).toContain('install_opencode_package()');
    expect(installer).toContain('install_pi_package()');
    expect(installer).toMatch(/install_coding_agents\(\) \{\n  log "installing coding agent CLIs"\n  install_claude_code_package\n  install_codex_package\n  install_opencode_package\n  install_pi_package\n  reconcile_agent_npm_prefix\n  finish_agent_install\n  log "coding agent CLIs installed"\n\}/);
    expect(installer).toContain('curl --fail --location --retry 3 --retry-delay 5 --retry-all-errors');
    expect(installer).toContain('sync-matrix-agent-skills.sh');
    expect(installer).toContain('claude-code|codex|opencode|pi|coding-agents|code-server|hermes|linux-tools|all');
    expect(installer).toContain('claude-code) with_pack_lock "$pack" install_claude_code ;;');
    expect(installer).toContain('codex) with_pack_lock "$pack" install_codex ;;');
    expect(installer).toContain('opencode) with_pack_lock "$pack" install_opencode ;;');
    expect(installer).toContain('pi) with_pack_lock "$pack" install_pi ;;');
    expect(installer).toContain('return 75');
    expect(installer).not.toContain('exit 0');
    expect(installer).toContain('systemctl start matrix-linux-tools.service');
    expect(installer).toContain('sudo systemctl start matrix-linux-tools.service');
    expect(installer).toContain('failed=0');
    expect(installer).toContain('if ! wait "$pid"; then');
    expect(installer).toContain('exit "$failed"');
    expect(installer).not.toMatch(/wait "\$pid_coding_agents" "\$pid_code_server"/);
    expect(ownerEnv).toContain('matrix_export_owner_env()');
    expect(ownerEnv).toContain('export HOME="$MATRIX_HOME"');
    expect(ownerEnv).toContain('export HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"');
    expect(ownerEnv).toContain('export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"');
    expect(ownerEnv).toContain('matrix_prepend_path_once()');
    expect(ownerEnv).toContain('matrix_prepend_path_once "$HOME/.local/bin"');
    expect(ownerEnv).toContain('matrix_prepend_path_once "/opt/matrix/bin"');
    expect(ownerEnv).toContain('matrix_reconcile_owner_home()');
    expect(ownerEnv).toContain('failed to copy %s to %s; leaving legacy directory in place');
    expect(ownerEnv).toContain('failed to remove legacy %s after copy; leaving in place');
    expect(ownerEnv).toContain('matrix_migrate_legacy_dotdir ".local" 0755 "$owner" "$group"');
    expect(ownerEnv).toContain('matrix_migrate_legacy_dotdir ".hermes" 0700 "$owner" "$group"');
    expect(hermesInstaller).toContain('source /opt/matrix/bin/matrix-owner-env');
    expect(hermesInstaller).toContain('matrix_install_owner_dirs "$MATRIX_RUNTIME_USER" "$MATRIX_RUNTIME_GROUP"');
    expect(hermesInstaller).toContain('matrix_migrate_legacy_dotdir ".hermes" 0700');
    expect(hermesInstaller).toContain('HOME="$MATRIX_RUNTIME_HOME"');
    expect(hermesInstaller).toContain('HERMES_HOME="$HERMES_HOME"');
    expect(hermesInstaller).toContain('XDG_CONFIG_HOME="$MATRIX_RUNTIME_HOME/.config"');
    for (const launcher of [gateway, shell, code]) {
      expect(launcher).toContain('if declare -F matrix_reconcile_owner_home >/dev/null 2>&1; then');
      expect(launcher).toContain('matrix_reconcile_owner_home "${MATRIX_RUNTIME_USER:-matrix}" "${MATRIX_RUNTIME_GROUP:-${MATRIX_RUNTIME_USER:-matrix}}"');
    }
  });

  it('packages an asynchronous developer tools first-boot service', () => {
    const root = process.cwd();
    const unit = readFileSync(join(root, 'distro/customer-vps/systemd/matrix-developer-tools.service'), 'utf8');
    const gatewayUnit = readFileSync(join(root, 'distro/customer-vps/systemd/matrix-gateway.service'), 'utf8');
    const codeServerUnit = readFileSync(join(root, 'distro/customer-vps/systemd/matrix-code-server.service'), 'utf8');
    const codeUnit = readFileSync(join(root, 'distro/customer-vps/systemd/matrix-code.service'), 'utf8');
    const installer = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-install-developer-tools'), 'utf8');

    expect(unit).toContain('Description=Matrix OS optional developer tools');
    expect(gatewayUnit).toContain('Environment=MATRIX_CODING_AGENTS_WORKSPACE_PROVIDERS=claude,codex,pi,opencode');
    expect(gatewayUnit).toContain('Environment=MATRIX_NODE_PREFIX=/opt/matrix/runtime/node');
    expect(gatewayUnit).toContain('Environment=MATRIX_HOME_MIRROR=true');
    expect(gatewayUnit).not.toContain('Environment=MATRIX_CODING_AGENTS_WORKSPACE_PROVIDER=1');
    expect(unit).toContain('After=network-online.target matrix-restore.service');
    expect(unit).toContain('EnvironmentFile=/opt/matrix/env/host.env');
    expect(unit).toContain('ExecStart=/opt/matrix/bin/matrix-install-developer-tools --tools-only');
    expect(unit).toContain('Restart=on-failure');
    expect(installer).toContain('is_tool_installed()');
    expect(installer).toContain('grep -qxF "$tool" "$INSTALLED_FILE" && [ -x "$NODE_PREFIX/bin/${bin_name}" ]');
    expect(installer).toContain('optional developer tool ${tool} already installed; skipping');
    expect(installer).toContain('TOOLS="${MATRIX_DEVELOPER_TOOLS-codex claude-code opencode pi}"');
    expect(installer).not.toContain('TOOLS="${MATRIX_DEVELOPER_TOOLS:-codex claude-code opencode pi}"');
    expect(installer).toContain('ensure_agent_sandbox_runtime()');
    expect(installer).toContain('ensure_terminal_runtime()');
    expect(installer).toContain('apt-get install -y software-properties-common');
    expect(installer).toContain('add-apt-repository -y universe');
    expect(installer).toContain('apt-get install -y bubblewrap socat');
    expect(installer).toContain('apt-get install -y zsh');
    expect(installer).toContain("cat >/etc/apparmor.d/bwrap <<'EOF'");
    expect(installer).toContain('systemctl reload apparmor');
    expect(installer).toContain('ensure_agent_sandbox_runtime');
    expect(installer.match(/\|\| return 1/g)?.length).toBeGreaterThanOrEqual(7);
    expect(installer).toContain('command -v bwrap >/dev/null 2>&1 && command -v socat >/dev/null 2>&1');
    expect(installer).toContain('if ! ensure_terminal_runtime; then');
    expect(installer).toContain('WARN: zsh provisioning failed; terminal will use the Bash fallback');
    const terminalModeGuard = installer.indexOf('if [ "$MODE" != "--sandbox-only" ]; then');
    const terminalReconciliation = installer.indexOf('if ! ensure_terminal_runtime; then');
    expect(terminalModeGuard).toBeGreaterThan(-1);
    expect(terminalReconciliation).toBeGreaterThan(terminalModeGuard);
    expect(installer).toContain('if ! ensure_agent_sandbox_runtime; then');
    expect(installer).toContain('coding-agent sandbox provisioning failed');
    expect(installer).toContain('MODE="${1:-}"');
    expect(installer).toContain('if [ "$MODE" != "--tools-only" ]; then');
    expect(installer).toContain('if [ "$MODE" = "--sandbox-only" ]; then');
    expect(gatewayUnit).toContain('ExecStartPre=+/opt/matrix/bin/matrix-install-developer-tools --sandbox-only');
    expect(gatewayUnit).toContain('TimeoutStartSec=720');
    expect(codeServerUnit).toContain('Description=Install Matrix OS code-server runtime');
    expect(codeServerUnit).toContain('ConditionPathExists=!/opt/matrix/runtime/code-server/bin/code-server');
    expect(codeServerUnit).toContain('ExecStart=/opt/matrix/bin/matrix-install-tool-pack code-server');
    expect(codeServerUnit).not.toContain('ExecStartPost=-/bin/systemctl start matrix-code.service');
    expect(codeUnit).toContain('Description=Matrix OS customer code editor');
    expect(codeUnit).toContain('After=matrix-restore.service');
    expect(codeUnit).not.toContain('After=matrix-restore.service matrix-code-server.service');
    expect(codeUnit).not.toContain('Wants=matrix-code-server.service');
    expect(codeUnit).toContain('ExecStart=/opt/matrix/bin/matrix-code');
    expect(codeUnit).toContain('TimeoutStartSec=1800');
    expect(codeUnit).toContain('ConditionPathExists=/opt/matrix/bin/matrix-code');
    expect(codeUnit).not.toContain('ConditionPathExists=/opt/matrix/runtime/code-server/bin/code-server');
  });

  it('owner env canonicalizes Hermes home and migrates legacy Hermes data', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-owner-env-'));
    const matrixHome = join(tempDir, 'home');
    const legacyHome = join(tempDir, 'legacy');
    const legacyJobDir = join(legacyHome, '.hermes', 'jobs');

    try {
      mkdirSync(legacyJobDir, { recursive: true });
      writeFileSync(join(legacyJobDir, 'watcher.json'), '{"status":"paused"}\n');

      const result = spawnSync('bash', ['-c', `
set -euo pipefail
source "$OWNER_ENV"
matrix_export_owner_env
matrix_reconcile_owner_home "$(id -un)" "$(id -gn)"
printf 'HOME=%s\\nHERMES_HOME=%s\\n' "$HOME" "$HERMES_HOME"
test -f "$MATRIX_HOME/.hermes/jobs/watcher.json"
test -L "$MATRIX_LEGACY_HOME/.hermes"
test "$(readlink "$MATRIX_LEGACY_HOME/.hermes")" = "$MATRIX_HOME/.hermes"
`], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          OWNER_ENV: join(root, 'distro/customer-vps/host-bin/matrix-owner-env'),
          MATRIX_HOME: matrixHome,
          MATRIX_LEGACY_HOME: legacyHome,
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stdout).toContain(`HOME=${matrixHome}`);
      expect(result.stdout).toContain(`HERMES_HOME=${matrixHome}/.hermes`);
      expect(existsSync(join(matrixHome, '.hermes', 'jobs', 'watcher.json'))).toBe(true);
      expect(lstatSync(join(legacyHome, '.hermes')).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('owner env leaves a self-hosted person\'s real home alone when legacy migration is skipped', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-owner-env-skip-'));
    const matrixHome = join(tempDir, 'alice', 'matrix');
    const personalHome = join(tempDir, 'alice');
    try {
      mkdirSync(join(personalHome, '.config', 'herdr'), { recursive: true });
      writeFileSync(join(personalHome, '.config', 'herdr', 'config.toml'), 'theme = "dark"\n');
      const result = spawnSync('bash', ['-c', `
set -euo pipefail
source "$OWNER_ENV"
matrix_export_owner_env
matrix_reconcile_owner_home "$(id -un)" "$(id -gn)"
test -d "$MATRIX_HOME/.config"
`], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          OWNER_ENV: join(root, 'distro/customer-vps/host-bin/matrix-owner-env'),
          MATRIX_HOME: matrixHome,
          MATRIX_LEGACY_HOME: personalHome,
          MATRIX_SKIP_LEGACY_HOME_MIGRATION: '1',
        },
      });
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(lstatSync(join(personalHome, '.config')).isSymbolicLink()).toBe(false);
      expect(existsSync(join(personalHome, '.config', 'herdr', 'config.toml'))).toBe(true);
      expect(existsSync(join(matrixHome, '.config', 'herdr'))).toBe(false);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('gateway launcher hands bundled app files to the configured runtime user', () => {
    const launcher = readFileSync(join(process.cwd(), 'distro/customer-vps/host-bin/matrix-gateway'), 'utf8');
    expect(launcher).toContain('runtime_owner="${MATRIX_RUNTIME_USER:-matrix}"');
    expect(launcher).toContain('chown -R "${runtime_owner}:${MATRIX_RUNTIME_GROUP:-$runtime_owner}" "$MATRIX_HOME/system/icons" "$MATRIX_HOME/apps"');
    expect(launcher).not.toContain('chown -R matrix:matrix');
  });

  it('bundled home sync preserves customized default app files', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-bundled-home-sync-'));
    const appDir = join(tempDir, 'app');
    const homeDir = join(tempDir, 'home');
    const bundledNotes = join(appDir, 'home', 'apps', 'notes', 'src');
    const homeNotes = join(homeDir, 'apps', 'notes', 'src');

    try {
      mkdirSync(bundledNotes, { recursive: true });
      mkdirSync(homeNotes, { recursive: true });

      writeFileSync(join(appDir, 'home', '.template-manifest.json'), JSON.stringify({
        'apps/notes/src/App.tsx': sha256('bundled v2'),
      }, null, 2));
      writeFileSync(join(homeDir, '.template-manifest.json'), JSON.stringify({
        'apps/notes/src/App.tsx': sha256('bundled v1'),
      }, null, 2));
      writeFileSync(join(appDir, 'home', 'apps', 'notes', 'src', 'App.tsx'), 'bundled v2');
      writeFileSync(join(homeDir, 'apps', 'notes', 'src', 'App.tsx'), 'custom user app');

      const result = spawnSync('bash', [join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets')], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          APP_DIR: appDir,
          MATRIX_HOME: homeDir,
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(join(homeDir, 'apps', 'notes', 'src', 'App.tsx'), 'utf8')).toBe('custom user app');
      expect(readFileSync(join(homeDir, 'system', 'logs', 'template-sync.log'), 'utf8')).toContain(
        'Skipped: apps/notes/src/App.tsx (customized by user)',
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('bundled home sync ships OS wallpapers but keeps other wallpapers user-owned', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-bundled-home-sync-wallpapers-'));
    const appDir = join(tempDir, 'app');
    const homeDir = join(tempDir, 'home');
    const templateWallpapers = join(appDir, 'home', 'system', 'wallpapers');
    const homeWallpapers = join(homeDir, 'system', 'wallpapers');

    try {
      mkdirSync(templateWallpapers, { recursive: true });
      mkdirSync(homeWallpapers, { recursive: true });

      // The template ships all seven OS wallpapers plus (hypothetically) an
      // entry whose name collides with a user upload — the prefix must stay
      // user-owned for everything except the seven exact bundled filenames.
      writeFileSync(join(appDir, 'home', '.template-manifest.json'), JSON.stringify({
        'system/wallpapers/macos-light.svg': sha256('macos light v1'),
        'system/wallpapers/matrix-dawn.webp': sha256('matrix dawn v1'),
        'system/wallpapers/matrix-dusk.webp': sha256('matrix dusk v1'),
        'system/wallpapers/matrix-night.webp': sha256('matrix night v1'),
        'system/wallpapers/moraine-lake.jpg': sha256('moraine v2'),
        'system/wallpapers/win11-bloom.jpg': sha256('win11 bloom v2'),
        'system/wallpapers/xp-bliss.jpg': sha256('xp bliss v1'),
        'system/wallpapers/custom.jpg': sha256('template custom'),
      }, null, 2));
      // Existing VPS home: a stale tracked bloom, a user upload, and a
      // user-modified file colliding with a template entry name.
      writeFileSync(join(homeDir, '.template-manifest.json'), JSON.stringify({
        'system/wallpapers/win11-bloom.jpg': sha256('win11 bloom v1'),
      }, null, 2));
      writeFileSync(join(templateWallpapers, 'macos-light.svg'), 'macos light v1');
      writeFileSync(join(templateWallpapers, 'matrix-dawn.webp'), 'matrix dawn v1');
      writeFileSync(join(templateWallpapers, 'matrix-dusk.webp'), 'matrix dusk v1');
      writeFileSync(join(templateWallpapers, 'matrix-night.webp'), 'matrix night v1');
      writeFileSync(join(templateWallpapers, 'moraine-lake.jpg'), 'moraine v2');
      writeFileSync(join(templateWallpapers, 'win11-bloom.jpg'), 'win11 bloom v2');
      writeFileSync(join(templateWallpapers, 'xp-bliss.jpg'), 'xp bliss v1');
      writeFileSync(join(templateWallpapers, 'custom.jpg'), 'template custom');
      writeFileSync(join(homeWallpapers, 'win11-bloom.jpg'), 'win11 bloom v1');
      writeFileSync(join(homeWallpapers, 'user-upload.jpg'), 'my own photo');
      writeFileSync(join(homeWallpapers, 'custom.jpg'), 'user customized');
      // A leftover from the superseded .svg wallpaper generation: no longer
      // in the system-owned set, so the sync must leave it alone.
      writeFileSync(join(homeWallpapers, 'xp-bliss.svg'), 'old svg from previous sync');
      writeFileSync(join(homeWallpapers, 'win11-bloom.svg'), 'old bloom svg from previous sync');

      const result = spawnSync('bash', [join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets')], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          APP_DIR: appDir,
          MATRIX_HOME: homeDir,
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      // Missing bundled wallpapers are added; tracked-but-stale ones update.
      expect(readFileSync(join(homeWallpapers, 'xp-bliss.jpg'), 'utf8')).toBe('xp bliss v1');
      expect(readFileSync(join(homeWallpapers, 'macos-light.svg'), 'utf8')).toBe('macos light v1');
      expect(readFileSync(join(homeWallpapers, 'matrix-dawn.webp'), 'utf8')).toBe('matrix dawn v1');
      expect(readFileSync(join(homeWallpapers, 'matrix-dusk.webp'), 'utf8')).toBe('matrix dusk v1');
      expect(readFileSync(join(homeWallpapers, 'matrix-night.webp'), 'utf8')).toBe('matrix night v1');
      expect(readFileSync(join(homeWallpapers, 'moraine-lake.jpg'), 'utf8')).toBe('moraine v2');
      expect(readFileSync(join(homeWallpapers, 'win11-bloom.jpg'), 'utf8')).toBe('win11 bloom v2');
      // User wallpapers are untouched — including one colliding with a
      // template manifest entry, proving the override is name-exact.
      expect(readFileSync(join(homeWallpapers, 'user-upload.jpg'), 'utf8')).toBe('my own photo');
      expect(readFileSync(join(homeWallpapers, 'custom.jpg'), 'utf8')).toBe('user customized');
      // Leftovers from the superseded .svg generation are user data now.
      expect(readFileSync(join(homeWallpapers, 'xp-bliss.svg'), 'utf8')).toBe('old svg from previous sync');
      expect(readFileSync(join(homeWallpapers, 'win11-bloom.svg'), 'utf8')).toBe('old bloom svg from previous sync');
      const log = readFileSync(join(homeDir, 'system', 'logs', 'template-sync.log'), 'utf8');
      expect(log).toContain('Added: system/wallpapers/xp-bliss.jpg');
      expect(log).toContain('Updated: system/wallpapers/win11-bloom.jpg');
      expect(log).toContain('Skipped: system/wallpapers/custom.jpg (protected user data)');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('bundled home sync upgrades pre-manifest system-owned first-party app files', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-bundled-home-sync-system-app-'));
    const appDir = join(tempDir, 'app');
    const homeDir = join(tempDir, 'home');
    const bundledResourceManager = join(appDir, 'home', 'apps', 'resource-manager', 'src');
    const homeResourceManager = join(homeDir, 'apps', 'resource-manager', 'src');

    try {
      mkdirSync(bundledResourceManager, { recursive: true });
      mkdirSync(homeResourceManager, { recursive: true });
      mkdirSync(join(appDir, 'home', 'apps', 'resource-manager'), { recursive: true });
      mkdirSync(join(homeDir, 'apps', 'resource-manager'), { recursive: true });

      const bundledManifest = JSON.stringify({
        name: 'Resource Manager',
        slug: 'resource-manager',
        author: 'system',
        listingTrust: 'first_party',
      }, null, 2);
      const oldSystemManifest = JSON.stringify({
        name: 'Resource Manager',
        slug: 'resource-manager',
        author: 'system',
        listingTrust: 'first_party',
      }, null, 2);
      writeFileSync(join(appDir, 'home', '.template-manifest.json'), JSON.stringify({
        'apps/resource-manager/matrix.json': sha256(bundledManifest),
        'apps/resource-manager/src/App.tsx': sha256('new bridged app'),
      }, null, 2));
      writeFileSync(join(homeDir, '.template-manifest.json'), '{}');
      writeFileSync(join(appDir, 'home', 'apps', 'resource-manager', 'matrix.json'), bundledManifest);
      writeFileSync(join(appDir, 'home', 'apps', 'resource-manager', 'src', 'App.tsx'), 'new bridged app');
      writeFileSync(join(homeDir, 'apps', 'resource-manager', 'matrix.json'), oldSystemManifest);
      writeFileSync(join(homeDir, 'apps', 'resource-manager', 'src', 'App.tsx'), 'old mock app');

      const result = spawnSync('bash', [join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets')], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          APP_DIR: appDir,
          MATRIX_HOME: homeDir,
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(join(homeDir, 'apps', 'resource-manager', 'src', 'App.tsx'), 'utf8')).toBe('new bridged app');
      expect(JSON.parse(readFileSync(join(homeDir, '.template-manifest.json'), 'utf8'))).toMatchObject({
        'apps/resource-manager/matrix.json': sha256(bundledManifest),
        'apps/resource-manager/src/App.tsx': sha256('new bridged app'),
      });
      expect(readFileSync(join(homeDir, 'system', 'logs', 'template-sync.log'), 'utf8')).toContain(
        'Updated: apps/resource-manager/src/App.tsx',
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('bundled home sync caches first-party app ownership by slug', () => {
    const script = readFileSync(
      join(process.cwd(), 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets'),
      'utf8',
    );

    expect(script).toContain('systemOwnedFirstPartyAppCache');
    expect(script).toContain('systemOwnedFirstPartyAppCache.has(slug)');
    expect(script).toContain('systemOwnedFirstPartyAppCache.set(slug');
  });

  it('bundled home sync recovers from a corrupt installed manifest', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-bundled-home-sync-corrupt-'));
    const appDir = join(tempDir, 'app');
    const homeDir = join(tempDir, 'home');
    const bundledNotes = join(appDir, 'home', 'apps', 'notes', 'src');
    const homeNotes = join(homeDir, 'apps', 'notes', 'src');

    try {
      mkdirSync(bundledNotes, { recursive: true });
      mkdirSync(homeNotes, { recursive: true });

      writeFileSync(join(appDir, 'home', '.template-manifest.json'), JSON.stringify({
        'apps/notes/src/App.tsx': sha256('bundled v2'),
      }, null, 2));
      writeFileSync(join(homeDir, '.template-manifest.json'), '{"apps/notes/src/App.tsx":');
      writeFileSync(join(appDir, 'home', 'apps', 'notes', 'src', 'App.tsx'), 'bundled v2');
      writeFileSync(join(homeDir, 'apps', 'notes', 'src', 'App.tsx'), 'bundled v2');

      const result = spawnSync('bash', [join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets')], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          APP_DIR: appDir,
          MATRIX_HOME: homeDir,
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(JSON.parse(readFileSync(join(homeDir, '.template-manifest.json'), 'utf8'))).toEqual({
        'apps/notes/src/App.tsx': sha256('bundled v2'),
      });
      expect(readFileSync(join(homeDir, 'system', 'logs', 'template-sync.log'), 'utf8')).toContain(
        'Ignoring invalid installed manifest',
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('bundled home sync rotates its log before appending past the size cap', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-bundled-home-sync-log-'));
    const appDir = join(tempDir, 'app');
    const homeDir = join(tempDir, 'home');
    const logDir = join(homeDir, 'system', 'logs');
    const logPath = join(logDir, 'template-sync.log');

    try {
      mkdirSync(join(appDir, 'home'), { recursive: true });
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(appDir, 'home', '.template-manifest.json'), '{}');
      writeFileSync(logPath, 'x'.repeat(240));

      const result = spawnSync('bash', [join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets')], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          APP_DIR: appDir,
          MATRIX_HOME: homeDir,
          TEMPLATE_SYNC_LOG_MAX_BYTES: '128',
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(`${logPath}.1`, 'utf8')).toBe('x'.repeat(240));
      expect(readFileSync(logPath, 'utf8')).toContain('Template sync completed');
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('bundled home sync treats log write failures as best effort', () => {
    const root = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), 'matrix-bundled-home-sync-log-fail-'));
    const appDir = join(tempDir, 'app');
    const homeDir = join(tempDir, 'home');
    const logDir = join(homeDir, 'system', 'logs');
    const logPath = join(logDir, 'template-sync.log');

    try {
      mkdirSync(join(appDir, 'home'), { recursive: true });
      mkdirSync(logPath, { recursive: true });
      writeFileSync(join(appDir, 'home', '.template-manifest.json'), JSON.stringify({
        'apps/notes/src/App.tsx': sha256('bundled v1'),
      }, null, 2));
      mkdirSync(join(appDir, 'home', 'apps', 'notes', 'src'), { recursive: true });
      writeFileSync(join(appDir, 'home', 'apps', 'notes', 'src', 'App.tsx'), 'bundled v1');

      const result = spawnSync('bash', [join(root, 'distro/customer-vps/host-bin/matrix-sync-bundled-home-assets')], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          APP_DIR: appDir,
          MATRIX_HOME: homeDir,
        },
      });

      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(result.stderr).toContain('unable to write template sync log');
      expect(JSON.parse(readFileSync(join(homeDir, '.template-manifest.json'), 'utf8'))).toEqual({
        'apps/notes/src/App.tsx': sha256('bundled v1'),
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('host bundle manifest keeps the sync-agent compatibility fields', () => {
    const root = process.cwd();
    const releaseScript = readFileSync(join(root, 'scripts/host-bundle-release.mjs'), 'utf8');

    expect(releaseScript).toContain('sha256: checksum');
    expect(releaseScript).toContain('size: bundleStat.size');
    expect(releaseScript).toContain('severity');
    expect(releaseScript).toContain('updateType');
    expect(releaseScript).toContain('bundleSha256: checksum');
    expect(releaseScript).toContain('incrementalManifest');
    expect(releaseScript).toContain('system-bundles/${release.version}/incremental-manifest.json');
  });

  it('publish script keeps platform secrets out of curl arguments', () => {
    const root = process.cwd();
    const publishScript = readFileSync(join(root, 'scripts/publish-release.sh'), 'utf8');

    expect(publishScript).toContain('AUTH_HEADER_FILE="$(mktemp)"');
    expect(publishScript).toContain('printf \'Authorization: Bearer %s\\n\' "$PLATFORM_SECRET" > "$AUTH_HEADER_FILE"');
    expect(publishScript).toContain('-H "@$AUTH_HEADER_FILE"');
    expect(publishScript).not.toContain('-H "Authorization: Bearer ${PLATFORM_SECRET}"');
  });

  it('publish script writes immutable R2 objects without overwriting existing keys', () => {
    const root = process.cwd();
    const publishScript = readFileSync(join(root, 'scripts/publish-release.sh'), 'utf8');

    expect(publishScript).toContain('upload_immutable_object()');
    expect(publishScript).toContain('object_exists()');
    expect(publishScript).toContain('verify_existing_bundle()');
    expect(publishScript).toContain('verify_existing_checksum()');
    expect(publishScript).toContain('verify_existing_incremental_manifest()');
    expect(publishScript).toContain('write_incremental_object_list()');
    expect(publishScript).toContain('HOST_BUNDLE_INCREMENTAL_UPLOAD_CONCURRENCY');
    expect(publishScript).toContain('upload_content_addressed_object()');
    expect(publishScript).toContain('incremental_requires_full_bundle()');
    expect(publishScript).toContain('Incremental manifest requires full bundle; skipping incremental file object uploads.');
    expect(publishScript).toContain('if incremental_requires_full_bundle; then');
    expect(publishScript).toContain('if ! incremental_requires_full_bundle; then');
    expect(publishScript).toContain('PreconditionFailed');
    expect(publishScript).toContain('incremental_upload_pids=()');
    expect(publishScript).toContain('incremental_upload_pids+=("$!")');
    expect(publishScript).toContain('while [ "${#incremental_upload_pids[@]}" -ge "$INCREMENTAL_UPLOAD_CONCURRENCY" ]; do');
    expect(publishScript).toContain('wait "$first_pid" || return');
    expect(publishScript).toContain('for upload_pid in "${incremental_upload_pids[@]}"; do');
    expect(publishScript).not.toContain('jobs -pr');
    expect(publishScript).not.toContain('wait -n');
    expect(publishScript).toContain('object_size "$BUNDLE_KEY"');
    expect(publishScript).toContain('bundle_object_sha256 "$BUNDLE_KEY"');
    expect(publishScript).toContain('checksum_object_sha256 "$CHECKSUM_KEY"');
    expect(publishScript).not.toContain('existing immutable bundle is missing checksum object');
    expect(publishScript).toContain('aws s3api put-object');
    expect(publishScript).toContain('--if-none-match');
    expect(publishScript).toContain('local metadata_sha256="${4:-$SHA256}"');
    expect(publishScript).toContain('--metadata "sha256=$metadata_sha256"');
    expect(publishScript).toContain('upload_immutable_object "$BUNDLE" "$BUNDLE_KEY" "application/gzip"');
    expect(publishScript).toContain('upload_immutable_object "$CHECKSUM_FILE" "$CHECKSUM_KEY" "text/plain; charset=utf-8"');
    expect(publishScript).toContain('upload_content_addressed_object "$object_file" "$object_key" "application/octet-stream" "$object_sha256"');
    expect(publishScript).not.toContain('verify_existing_content_object()');
    expect(publishScript).not.toContain('verify_existing_content_object "$object_key" "$object_size" "$object_sha256"');
    expect(publishScript).toContain('validate_incremental_object_list()');
    expect(publishScript).toContain('validate_incremental_object_list');
    expect(publishScript).toContain('(^|[^0-9])412([^0-9]|$)');
    expect(publishScript).toContain('upload_immutable_object "$INCREMENTAL_MANIFEST" "$INCREMENTAL_MANIFEST_KEY" "application/json; charset=utf-8" "$INCREMENTAL_MANIFEST_SHA256"');
    expect(publishScript).toContain(': "${R2_ACCOUNT_ID:?set R2_ACCOUNT_ID or R2_ENDPOINT}"');
    expect(publishScript).toContain('if [ -z "${R2_ENDPOINT:-}" ]; then');
    expect(publishScript).not.toContain('aws s3 cp "$BUNDLE" "s3://$R2_BUCKET/$BUNDLE_KEY"');
  });

  it('publish script falls back to the checked-in Node R2 publisher when aws is unavailable', () => {
    const root = process.cwd();
    const publishScript = readFileSync(join(root, 'scripts/publish-release.sh'), 'utf8');
    const nodePublisher = readFileSync(join(root, 'scripts/publish-release-r2.mjs'), 'utf8');

    expect(publishScript).toContain('command -v aws');
    expect(publishScript).toContain('scripts/publish-release-r2.mjs');
    expect(publishScript).toContain('exec node "$ROOT_DIR/scripts/publish-release-r2.mjs"');
    expect(nodePublisher).toContain('IfNoneMatch: "*"');
    expect(nodePublisher).toContain('existing immutable bundle has no checksum metadata');
    expect(nodePublisher).toContain('incrementalManifestKey');
    expect(nodePublisher).toContain('incremental-manifest.json');
    expect(nodePublisher).toContain('incrementalObjectEntries');
    expect(nodePublisher).toContain('incrementalRequiresFullBundle');
    expect(nodePublisher).toContain('validateIncrementalObjects');
    expect(nodePublisher).toContain('await validateIncrementalObjects(incrementalObjects);');
    expect(nodePublisher).toContain('Incremental manifest requires full bundle; skipping incremental file object uploads.');
    expect(nodePublisher).toContain('system-bundles/objects/sha256/${file.sha256}');
    expect(nodePublisher).toContain('Uploading ${incrementalObjects.length} incremental file objects');
    expect(nodePublisher).toContain('"application/octet-stream"');
    expect(nodePublisher).not.toContain('head.Metadata?.sha256 && head.Metadata.sha256 !== expectedSha256');
    expect(nodePublisher).toContain('R2_ACCESS_KEY_ID');
    expect(nodePublisher).toContain('R2_SECRET_ACCESS_KEY');
    expect(nodePublisher).toContain('AbortSignal.timeout(30_000)');
    expect(nodePublisher).toContain('const accountId = process.env.R2_ACCOUNT_ID;');
    expect(nodePublisher).toContain('process.env.R2_ENDPOINT ||');
    expect(nodePublisher).toContain('(accountId ? `https://${accountId}.r2.cloudflarestorage.com` : required("R2_ACCOUNT_ID"))');
  });

  it('host bundle release workflow stamps the resolved channel into release metadata before packaging', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain('channel: ${{ steps.channel.outputs.channel }}');
    expect(workflow).toContain('id: channel');
    expect(workflow).toContain('HOST_BUNDLE_CHANNEL: ${{ steps.channel.outputs.channel }}');
    expect(workflow).toContain('HOST_BUNDLE_CHANNEL: ${{ needs.build.outputs.channel }}');
    expect(workflow).toContain("PLATFORM_PUBLIC_URL: ${{ vars.PLATFORM_PUBLIC_URL || 'https://app.matrix-os.com' }}");
    expect(workflow).toContain('R2_ACCOUNT_ID: ${{ secrets.R2_BUNDLES_ACCOUNT_ID || secrets.R2_ACCOUNT_ID }}');
    expect(workflow).toContain('timeout-minutes: 90');
    expect(workflow).toContain('AWS_ACCESS_KEY_ID: ${{ secrets.R2_BUNDLES_ACCESS_KEY_ID || secrets.R2_ACCESS_KEY_ID }}');
    expect(workflow).toContain('AWS_SECRET_ACCESS_KEY: ${{ secrets.R2_BUNDLES_SECRET_ACCESS_KEY || secrets.R2_SECRET_ACCESS_KEY }}');
    expect(workflow).toContain("R2_BUCKET: ${{ vars.R2_BUNDLES_BUCKET || vars.R2_BUCKET || 'matrixos-sync' }}");
    expect(workflow).toContain("R2_ENDPOINT: ${{ vars.R2_BUNDLES_ENDPOINT || vars.R2_ENDPOINT || format('https://{0}.r2.cloudflarestorage.com', secrets.R2_BUNDLES_ACCOUNT_ID || secrets.R2_ACCOUNT_ID) }}");
    expect(workflow).toContain('-X POST "${PLATFORM_PUBLIC_URL%/}/vps/deploy"');
    expect(workflow).toContain('DEPLOY_RESPONSE="$(curl --fail --silent --show-error --max-time 60 \\');
    expect(workflow).toContain("MATRIX_PLATFORM_SPEECH_RUNTIME_ENABLED: ${{ vars.MATRIX_PLATFORM_SPEECH_RUNTIME_ENABLED || 'false' }}");
    expect(workflow).toContain('-X POST "${PLATFORM_PUBLIC_URL%/}/vps/speech/activate"');
    expect(workflow).not.toContain('HOST_BUNDLE_CHANNEL: ${{ steps.meta.outputs.channel }}');
    expect(workflow).not.toContain('-X POST "https://app.matrix-os.com/vps/deploy"');
  });

  it('preview VPS workflow publishes deployable host bundle artifacts', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('VERSION="${REQUESTED_VERSION:-v$(date -u +%Y.%m.%d)-pr${PR_NUMBER}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-${HEAD_SHA:0:7}}"');
    expect(workflow).toContain('dist/host-bundle/incremental-manifest.json');
    expect(workflow).toContain('dist/host-bundle/objects/**');
    expect(workflow).toContain('./scripts/publish-release.sh "$VERSION" --channel none');
    expect(workflow).toContain('-X POST "${PLATFORM_PUBLIC_URL}/vps/deploy"');
  });

  it('preview VPS workflow waits for the exact healthy runtime before advertising it', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');
    const runtimeReader = readFileSync(join(root, 'scripts/read-preview-runtime.sh'), 'utf8');

    expect(workflow).toContain('Waiting for ${HANDLE} to install ${VERSION}');
    expect(workflow).toContain('runtime="$(.trusted-preview-workflow/scripts/read-preview-runtime.sh)"');
    expect(runtimeReader).toContain(
      'select(.handle == $h and .runtimeSlot == $h and .status != "deleted" and .deletedAt == null)',
    );
    expect(workflow).toContain('.healthy == true and .runtimeVersion == $v');
    expect(workflow).toContain('Preview ready: ${HANDLE} is healthy on ${VERSION}');
    expect(workflow).toContain('Timed out waiting for ${HANDLE} to install ${VERSION}');
    expect(workflow.indexOf('Preview ready: ${HANDLE} is healthy on ${VERSION}'))
      .toBeLessThan(workflow.indexOf('name: Comment preview URL on PR'));
  });

  it('preview VPS workflow verifies the active app version and repairs only its disposable updater transition', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('probe_active_bundle_version()');
    expect(workflow).toContain('/opt/matrix/app/BUNDLE_VERSION');
    expect(workflow).toContain('os.O_RDONLY | os.O_NOFOLLOW');
    expect(workflow).toContain('PLATFORM_SIGNING_SECRET="$PLATFORM_SECRET" node');
    expect(workflow).not.toContain("' \"$HANDLE\" \"$PLATFORM_SECRET\")");
    expect(workflow).toContain('active_bundle_version="$(probe_active_bundle_version 2>/dev/null)"');
    expect(workflow).toContain('if [ "$active_bundle_version" != "$VERSION" ]; then');
    expect(workflow).toContain('[[ "$HANDLE" =~ ^pr-[1-9][0-9]{0,9}$ ]]');
    expect(workflow).toContain('transition_repair_attempted=false');
    expect(workflow).toContain('[ "$transition_repair_attempted" != false ]');
    expect(workflow).toContain('["/usr/bin/sudo","/usr/bin/systemctl","restart","matrix-sync-agent.service"]');
    expect(workflow.match(/code="\$\(attempt\)"/g)).toHaveLength(3);
    expect(workflow).toContain('Active app version for ${HANDLE}: ${active_bundle_version:-unavailable}');
    expect(workflow).toContain('.healthy == true and .runtimeVersion == $v');
    expect(workflow).toContain('[ "$active_bundle_version" = "$VERSION" ]');
    expect(workflow).toContain("printf '%s' \"$address\" | grep -Eq '^([0-9]{1,3}\\.){3}[0-9]{1,3}$'");
  });

  it('user-systemd acceptance recovers only its exact disposable preview updater', () => {
    const root = process.cwd();
    const workflow = readFileSync(
      join(root, '.github/workflows/user-systemd-terminal-production-acceptance.yml'),
      'utf8',
    );

    expect(workflow).toContain('name: Recover the exact-head disposable preview updater');
    expect(workflow).toContain('runs?head_sha=${HEAD_SHA}&per_page=100');
    expect(workflow).not.toContain('runs?head_sha=${HEAD_SHA}&event=pull_request&per_page=100');
    expect(workflow).toContain('(.event == "pull_request" or .event == "workflow_dispatch")');
    expect(workflow).toContain('.conclusion == "success"');
    expect(workflow).toContain('gh run view "$preview_run_id" --repo "$GITHUB_REPOSITORY" --log');
    expect(workflow).toContain('Preview version: v[0-9]{4}');
    expect(workflow).toContain('actions/runs/${candidate}/artifacts');
    expect(workflow).toContain('select(.name == $name and .expired == false)');
    expect(workflow).not.toContain('gh run download "$preview_run_id"');
    expect(workflow).toContain('^v[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}-pr${PR}(-[0-9]+-[0-9]+)?-[0-9a-f]{7}$');
    expect(workflow).toContain('select(.handle == $handle and .runtimeSlot == $handle');
    expect(workflow).toContain('x-matrix-acceptance-signature');
    expect(workflow).toContain('x-matrix-acceptance-response-signature');
    expect(workflow).toContain('classify_recovery_phase');
    expect(workflow).toContain('diagnose_recovery_state');
    expect(workflow).toContain('phase=(idle|prepare|download|verify|extract|terminal-runtime|app-install|host-bin|health|invalid)');
    expect(workflow).toContain('error=(none|apply_failed|apply_interrupted|bundle_extract_failed|bundle_layout_invalid|checksum_mismatch|download_failed|download_metadata_changed|insufficient_disk_space|post_install_health_failed|post_install_host_bin_failed|post_install_release_metadata_failed|post_install_rollback_failed|post_install_runtime_version_mismatch|post_install_service_start_failed|post_install_terminal_health_failed|post_install_terminal_start_failed|pre_install_service_stop_failed|release_metadata_invalid|terminal_runtime_helper_install_failed|terminal_runtime_install_failed|update_target_mismatch|update_transaction_prepare_failed|invalid)');
    expect(workflow).toContain('recovery_diagnostic="$(diagnose_recovery_state 2>/dev/null || printf \'phase=invalid error=invalid\\n\')"');
    expect(workflow).toContain('initial_recovery_diagnostic="$(diagnose_recovery_state 2>/dev/null || printf \'phase=invalid error=invalid\\n\')"');
    expect(workflow).toContain('/usr/bin/python3 - "$error_path"');
    expect(workflow).toContain('os.O_RDONLY | os.O_NOFOLLOW');
    expect(workflow).not.toContain('/usr/bin/jq -r \'.code // ""\' "$error_path"');
    expect(workflow).toContain('retry_progress_observed=false');
    expect(workflow).toContain('{ [ "$diagnostic_error" = none ] || [ "$diagnostic_phase" != "$recovery_phase" ]; }; then');
    expect(workflow).toContain('if [ "$retry_progress_observed" = true ] && [ "$diagnostic_error" != none ]; then');
    expect(workflow).toContain('Exact-head updater reported a bounded failure: ${recovery_diagnostic}.');
    expect(workflow).toContain('readiness=${last_host_readiness}; ${recovery_diagnostic}.');
    expect(workflow).toContain('idle|prepare|download|verify|extract|terminal-runtime)');
    expect(workflow).toContain('app-install|host-bin|health|invalid)');
    expect(workflow).toContain('[ "$recovery_phase" = terminal-runtime ]');
    expect(workflow).toContain('if ! matrix_uid="$(jq -er');
    expect(workflow).toContain('Owner user-manager reload failed during bounded recovery.');
    expect(workflow).toContain('["/usr/bin/sudo","/usr/bin/systemctl","stop","--no-block","matrix-sync-agent.service"]');
    expect(workflow).toContain('["/usr/bin/sudo","/usr/bin/systemctl","reset-failed","matrix-sync-agent.service"]');
    expect(workflow).toContain('["/usr/bin/sudo","/usr/bin/systemctl","start","matrix-sync-agent.service"]');
    expect(workflow).toContain("'{version: $version, handle: $handle}'");
    expect(workflow).toContain('--data-binary "$deploy_body"');
    expect(workflow).not.toContain('name: Resolve exact-head disposable preview');
    expect(workflow.indexOf('name: Recover the exact-head disposable preview updater'))
      .toBeLessThan(workflow.indexOf('name: Install bounded acceptance assets through the authenticated runtime'));
  });

  it('unrelated PR labels cannot cancel an active preview deployment', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain("github.event.action == 'labeled'");
    expect(workflow).toContain("github.event.label.name != 'preview-vps'");
    expect(workflow).toContain('github.run_id || \'active\'');
  });

  it('preview VPS workflow uses the durable preview provision contract', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('-X POST "${PLATFORM_PUBLIC_URL}/vps/preview/provision"');
    expect(workflow).toContain('--arg bundle_version "$VERSION"');
    expect(workflow).toContain('{clerkUserId: $owner, handle: $handle, runtimeSlot: $handle, accessClerkUserIds: $access, bundleVersion: $bundle_version}');
    expect(workflow).not.toContain('-X POST "${PLATFORM_PUBLIC_URL}/vps/provision"');
    expect(workflow).not.toContain('"runtimeSlot":"preview"');
    expect(workflow).toContain('PREVIEW_CLERK_ACCESS_USER_IDS');
    expect(workflow).toContain('accessClerkUserIds: $access');
    expect(workflow.match(/type == "array" and length <= 8/g)).toHaveLength(2);
    expect(workflow.match(/index\(\$owner\) == null/g)).toHaveLength(2);
    expect(workflow).toContain("type == \"array\" and length <= 8");
  });

  it('preview VPS workflow accepts only a valid 202 provision response', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('if [ "$code" != "202" ]; then');
    expect(workflow).toContain('accepted_machine_id="$(jq -er');
    expect(workflow).toContain('.status == "provisioning" or .status == "running"');
    expect(workflow).toContain('.etaSeconds | type == "number" and . >= 0');
  });

  it('preview VPS workflow requires immediate fleet visibility after acceptance', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('Immediate fleet visibility for ${HANDLE}: ${status}');
    expect(workflow).toContain(
      'select(.handle == $h and .machineId == $id and .runtimeSlot == $h and .deletedAt == null)',
    );
    expect(workflow).toContain('if [ "$status" != "provisioning" ] && [ "$status" != "running" ]; then');
    expect(workflow.indexOf('Immediate fleet visibility for ${HANDLE}: ${status}'))
      .toBeLessThan(workflow.indexOf('PREVIEW_MACHINE_ID="$accepted_machine_id" ./scripts/wait-preview-provisioning.sh'));
  });

  it('preview VPS workflow safely resumes an existing active preview', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('provisioning|running)');
    expect(workflow).toContain('if [ "$runtime_slot" = "$HANDLE" ]; then');
    expect(workflow).toContain('Reusing existing ${HANDLE} preview (${status})');
    expect(workflow).not.toContain('Fleet returned an active preview without a machine ID.');
    expect(workflow).toContain('requires exact-slot adoption from ${runtime_slot:-unset}');
    expect(workflow).toContain('also reconciles the complete access');
    expect(workflow).toContain('absent|failed)');
    expect(workflow.match(/\/vps\/preview\/provision/g)).toHaveLength(1);
  });

  it('preview VPS workflow prefers active same-handle rows over failed history', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('if .status == "running" then 0');
    expect(workflow).toContain('elif .status == "provisioning" then 1');
    expect(workflow).toContain('elif .status == "failed" then 2');
    expect(workflow).toContain('sort_by(._preview_rank, (if .runtimeSlot == $h then 0 else 1 end), .provisionedAt)');
  });

  it('preview VPS workflow excludes soft-retired rows from every fleet lookup', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');
    const provisioningWait = readFileSync(join(root, 'scripts/wait-preview-provisioning.sh'), 'utf8');
    const runtimeReader = readFileSync(join(root, 'scripts/read-preview-runtime.sh'), 'utf8');

    expect(workflow.match(/select\(\.handle == \$h and \.status != "deleted" and \.deletedAt == null\)/g))
      .toHaveLength(2);
    expect(workflow).toContain(
      'select(.handle == $h and .machineId == $id and .runtimeSlot == $h and .deletedAt == null)',
    );
    expect(provisioningWait).toContain('select(.handle == $h and .machineId == $id and .deletedAt == null)');
    expect(runtimeReader).toContain(
      'select(.handle == $h and .runtimeSlot == $h and .status != "deleted" and .deletedAt == null)',
    );
    expect(workflow).toContain(
      'select((.handle | test("^pr-[0-9]+$")) and .status != "deleted" and .deletedAt == null)',
    );
  });

  it('manual preview dispatch resolves the target PR head and validates a pinned version', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('gh api "repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}"');
    expect(workflow).toContain('head_sha="$(jq -r .head.sha <<< "$pr_json")"');
    expect(workflow).toContain('head_repo="$(jq -r .head.repo.full_name <<< "$pr_json")"');
    expect(workflow).toContain('if [ "$head_repo" != "$GITHUB_REPOSITORY" ]; then');
    expect(workflow).toContain('ref: ${{ needs.gate.outputs.head_sha }}');
    expect(workflow).toContain('REQUESTED_VERSION: ${{ needs.gate.outputs.requested_version }}');
    expect(workflow).toContain('VERSION="${REQUESTED_VERSION:-v$(date -u +%Y.%m.%d)-pr${PR_NUMBER}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-${HEAD_SHA:0:7}}"');
    expect(workflow).toContain('^v[0-9]{4}\\\\.[0-9]{2}\\\\.[0-9]{2}-pr${PR_NUMBER}(-[0-9]+-[0-9]+)?-[0-9a-f]{7}$');
    expect(workflow).toContain('Invalid pinned preview version');
    expect(workflow).toContain('[ "${REQUESTED_VERSION##*-}" != "${head_sha:0:7}" ]');
  });

  it('manual preview dispatch can tear down one exact disposable PR handle', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('teardown_preview:');
    expect(workflow).toContain('TEARDOWN_PREVIEW: ${{ inputs.teardown_preview }}');
    expect(workflow).toContain('if [ "$TEARDOWN_PREVIEW" = "true" ]; then');
    expect(workflow).toContain('action="teardown"');
    expect(workflow.indexOf('if [ "$TEARDOWN_PREVIEW" = "true" ]; then'))
      .toBeLessThan(workflow.indexOf('if [ "$VERIFY_INVENTORY" = "true" ]; then'));
    expect(workflow).toContain("if: needs.execution_origin.result == 'success' && needs.execution_origin.outputs.allowed == 'true' && needs.gate.outputs.action == 'teardown'");
    expect(workflow).toContain(
      'select(.handle == $h and .status != "deleted" and .deletedAt == null)',
    );
  });

  it('manual preview verification uses a short-lived token from an active QA session', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('verify_inventory:');
    expect(workflow).toContain('action="verify"');
    expect(workflow).toContain('https://api.clerk.com/v1/users/${preview_user_id}');
    expect(workflow).toContain('Configured preview verification user is unavailable (HTTP ${user_code}).');
    expect(workflow).toContain('https://api.clerk.com/v1/sessions?user_id=${preview_user_id}&status=active&limit=10');
    expect(workflow).toContain('https://api.clerk.com/v1/sessions/${session_id}/tokens');
    expect(workflow).toContain("--data-binary '{\"expires_in_seconds\":60}'");
    expect(workflow.match(/Clerk-API-Version: 2025-11-10/g)).toHaveLength(3);
    expect(workflow).toContain('"${PLATFORM_PUBLIC_URL}/api/auth/computers"');
    expect(workflow).toContain('select(.handle == $h and .runtimeSlot == $h and .kind == "preview")');
    expect(workflow).toContain('for preview_user_id in "${preview_user_ids[@]}"');
    expect(workflow).not.toContain('echo "$session_token"');
    expect(workflow).not.toContain('/sessions/${session_id}/revoke');
  });

  it('pinned preview redeploys skip bundle build and immutable publication', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');

    expect(workflow).toContain('action="deploy_existing"');
    expect(workflow).toContain("if: needs.gate.outputs.action == 'deploy'");
    expect(workflow).toContain("if: always() && needs.execution_origin.result == 'success' && needs.execution_origin.outputs.allowed == 'true' && ((needs.gate.outputs.action == 'deploy' && needs.build.result == 'success') || needs.gate.outputs.action == 'deploy_existing')");
    expect(workflow).toContain("if: needs.gate.outputs.action == 'deploy'");
    expect(workflow).toContain("VERSION: ${{ needs.gate.outputs.action == 'deploy_existing' && needs.gate.outputs.requested_version || needs.build.outputs.version }}");
  });

  it('host bundle release workflow can skip dev bundles only through explicit manual input', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain('skip_dev_bundle:');
    expect(workflow).toContain('Dev bundle gate');
    expect(workflow).toContain('SKIP_DEV_BUNDLE_INPUT');
    expect(workflow).toContain('scripts/ci/dev-bundle-gate.sh');
    expect(workflow).toContain("needs.dev-bundle-gate.outputs.should_build == 'true'");
    expect(workflow).toContain('Validate public build environment');
    expect(workflow).toContain('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: ${{ secrets.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY }}');
    expect(workflow).toContain('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is required for host bundle releases.');
    expect(workflow).toContain('pk_test_Y2xlcmsuZXhhbXBsZS5jb20k');
    expect(workflow).toContain('Refusing to publish a host bundle with the example Clerk publishable key.');
    expect(workflow).not.toContain('HEAD_COMMIT_MESSAGE');
    expect(workflow).not.toContain('CHANGED_FILES="$changed_files"');
    expect(workflow.slice(workflow.indexOf('\n  publish:'), workflow.indexOf('\n  enqueue-golden-snapshot:')))
      .not.toContain('continue-on-error: true');
  });

  it('host bundle release workflow waits for same-sha CI instead of duplicating the full suite', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');
    const ciGate = workflow.slice(workflow.indexOf('\n  ci-gate:'), workflow.indexOf('\n  build:'));

    expect(workflow).toContain('actions: read');
    expect(workflow).toContain('name: Same-SHA CI gate');
    expect(ciGate).toContain('timeout-minutes: 95');
    expect(ciGate).toContain('CI_GATE_TIMEOUT_SECONDS: "5400"');
    expect(ciGate).toContain('deadline=$((SECONDS + CI_GATE_TIMEOUT_SECONDS))');
    expect(ciGate).not.toContain('deadline=$((SECONDS + 30 * 60))');
    expect(workflow).toContain('TARGET_SHA: ${{ github.sha }}');
    expect(workflow).toContain('CI_WORKFLOW_FILE: ci.yml');
    expect(workflow).toContain('--workflow "$CI_WORKFLOW_FILE"');
    expect(workflow).toContain('--commit "$TARGET_SHA"');
    expect(workflow).toContain('Could not read CI workflow status for $TARGET_SHA; retrying...');
    expect(workflow).toContain('gh run view "$success_id"');
    expect(workflow).toContain('Could not read CI jobs for $TARGET_SHA; retrying...');
    expect(workflow).toContain('Timed out verifying CI jobs for $TARGET_SHA after repeated GitHub API failures');
    expect(workflow).toContain('CI workflow run passed but a job was not successful for $TARGET_SHA');
    expect(workflow).toContain('CI passed for $TARGET_SHA');
    expect(workflow).toContain('All same-SHA CI runs are completed but none succeeded for $TARGET_SHA');
    expect(workflow).toContain('Timed out waiting for CI to pass on $TARGET_SHA');
    expect(workflow).toContain('after repeated GitHub API failures');
    expect(workflow).toContain('needs: [dev-bundle-gate, ci-gate]');
    expect(workflow).not.toContain('run: bun run typecheck');
    expect(workflow).not.toContain('run: bun run test');
  });

  it('host bundle release workflow keeps tag pushes triggerable', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain('tags:');
    expect(workflow).toContain('- "v*"');
    expect(workflow).not.toContain('paths-ignore:');
  });

  it('host bundle release workflow uploads only publishable bundle artifacts', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain('name: Upload bundle artifact');
    expect(workflow).toContain('dist/host-bundle/matrix-host-bundle.tar.gz');
    expect(workflow).toContain('dist/host-bundle/matrix-host-bundle.tar.gz.sha256');
    expect(workflow).toContain('dist/host-bundle/incremental-manifest.json');
    expect(workflow).toContain('dist/host-bundle/objects/**');
    expect(workflow).toContain('dist/host-bundle/manifest.json');
    expect(workflow).toContain('dist/host-bundle/release.json');
    expect(workflow).not.toContain('path: dist/host-bundle/');
    expect(workflow).not.toContain('dist/host-bundle/stage');
  });

  it('host bundle release workflow normalizes downloaded artifact layout before publishing', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain('path: dist/host-bundle-artifact');
    expect(workflow).toContain('name: Normalize downloaded bundle artifact');
    expect(workflow).toContain('BUNDLE_FILE="$(find "$ARTIFACT_DIR" -type f -name matrix-host-bundle.tar.gz -print -quit)"');
    expect(workflow).toContain('TARGET_DIR="dist/host-bundle"');
    expect(workflow).toContain('for file in matrix-host-bundle.tar.gz matrix-host-bundle.tar.gz.sha256 incremental-manifest.json manifest.json release.json; do');
    expect(workflow).toContain('cp "$SOURCE_DIR/$file" "$TARGET_DIR/$file"');
    expect(workflow).toContain('cp -a "$SOURCE_DIR/objects" "$TARGET_DIR/objects"');
  });

  it('host bundle release workflow cancels only superseded dev-channel builds', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain("group: host-bundle-release-${{ github.event_name == 'workflow_dispatch' && inputs.channel || github.ref_type == 'tag' && github.ref_name || 'dev' }}");
    expect(workflow).toContain("cancel-in-progress: ${{ github.ref_type != 'tag' && (github.event_name != 'workflow_dispatch' || inputs.channel == 'dev' || inputs.channel == '') }}");
    expect(workflow).not.toContain('cancel-in-progress: false');
  });

  it('host bundle release workflow generates friendly stable changelogs from commit subjects', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');

    expect(workflow).toContain('fetch-depth: 0');
    expect(workflow).toContain('node scripts/release-changelog.mjs --base "$BASE_SHA" --head "$GITHUB_SHA"');
    expect(workflow).toContain('DELIMITER="CHANGELOG_${GITHUB_RUN_ID}_${GITHUB_RUN_ATTEMPT}_${GITHUB_SHA}"');
    expect(workflow).toContain('changelog<<$DELIMITER');
    expect(workflow).not.toContain('changelog<<EOF');
  });

  it('dev bundle gate builds branch pushes even when commit messages request a skip', () => {
    const result = runDevBundleGate({
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF_TYPE: 'branch',
      HEAD_COMMIT_MESSAGE: 'feat: update docs [skip dev-bundle]',
      SKIP_DEV_BUNDLE_INPUT: 'false',
      CHANGED_FILES: 'packages/kernel/src/index.ts',
    });

    expect(result.output).toContain('should_build=true');
    expect(result.output).toContain('reason=host bundle build required');
  });

  it('dev bundle gate builds main branch pushes even for metadata-only changes', () => {
    const result = runDevBundleGate({
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF_TYPE: 'branch',
      HEAD_COMMIT_MESSAGE: 'docs: update landing page',
      SKIP_DEV_BUNDLE_INPUT: 'false',
      CHANGED_FILES: ['docs/dev/onboarding.md', 'docs/dev/releases.md', 'README.md', 'AGENTS.md'].join('\n'),
    });

    expect(result.output).toContain('should_build=true');
    expect(result.output).toContain('reason=host bundle build required');
  });

  it('dev bundle gate only skips when workflow dispatch explicitly requests it', () => {
    const result = runDevBundleGate({
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_REF_TYPE: 'branch',
      HEAD_COMMIT_MESSAGE: 'docs: update workflow notes',
      SKIP_DEV_BUNDLE_INPUT: 'true',
      CHANGED_FILES: 'packages/gateway/src/index.ts',
    });

    expect(result.output).toContain('should_build=false');
    expect(result.output).toContain('reason=skip_dev_bundle workflow input was true');
  });

  it('dev bundle gate builds tag releases even for metadata-only tag targets', () => {
    const result = runDevBundleGate({
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF_TYPE: 'tag',
      HEAD_COMMIT_MESSAGE: 'docs: release notes [skip dev-bundle]',
      SKIP_DEV_BUNDLE_INPUT: 'false',
      CHANGED_FILES: 'README.md',
    });

    expect(result.output).toContain('should_build=true');
    expect(result.output).toContain('reason=tag releases always build by default');
  });

  it('dev bundle gate builds branch pushes with host-bundle-relevant changes', () => {
    const result = runDevBundleGate({
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF_TYPE: 'branch',
      HEAD_COMMIT_MESSAGE: 'feat: update gateway',
      SKIP_DEV_BUNDLE_INPUT: 'false',
      CHANGED_FILES: ['docs/dev/releases.md', 'packages/gateway/src/index.ts'].join('\n'),
    });

    expect(result.output).toContain('should_build=true');
    expect(result.output).toContain('reason=host bundle build required');
  });

  it('update launcher triggers the sync agent update and rollback paths', () => {
    const root = process.cwd();
    const updater = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-update'), 'utf8');

    expect(updater).toContain('/opt/matrix/app/.update-available.json');
    expect(updater).toContain('/opt/matrix/app/.update-channel');
    expect(updater).toContain('/opt/matrix/app/.update-version');
    expect(updater).toContain('touch /opt/matrix/app/.update-now');
    expect(updater).toContain('touch /opt/matrix/app/.rollback-now');
    expect(updater).toContain('touch /opt/matrix/app/.update-repair-now');
    expect(updater).toContain('repair)');
    expect(updater).toContain('matrix-update --no-tail repair');
    expect(updater).toContain('if [ "$tail_logs" -eq 0 ]; then');
    expect(updater).toContain('stable|canary|beta|dev|v[0-9]*|main-[A-Za-z0-9]*');
    expect(updater).toContain('journalctl -u matrix-sync-agent -f --no-pager -n 20');
    expect(updater).toContain('Usage: matrix-update [--no-tail] [apply|rollback|repair|stable|canary|beta|dev|v<version>|main-<build>]');
  });

  it('sync agent distinguishes newer and older date-based host bundles', () => {
    const syncAgent = readFileSync(join(process.cwd(), 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8')
      .replace(/# BEGIN update manifest library loader[\s\S]*?# END update manifest library loader/,
        readFileSync(join(process.cwd(), 'distro/customer-vps/host-bin/matrix-update-manifest'), 'utf8'));

    expect(compareSyncAgentVersions('v2026.08.06-1', 'v2026.08.05-912')).toBe('newer');
    expect(compareSyncAgentVersions('v2026.08.05-912', 'v2026.08.05-912')).toBe('equal');
    expect(compareSyncAgentVersions('v2026.08.04-898', 'v2026.08.05-912')).toBe('older');
    expect(compareSyncAgentVersions('v0.0.0-preview', 'v2026.08.05-912')).toBe('unknown');
    expect(syncAgent).toContain('version_comparison="$(compare_host_bundle_versions "$remote_version" "$cur")"');
    expect(syncAgent).toContain('if [ "$version_comparison" = "older" ]; then');
    expect(syncAgent).toContain('Ignoring older channel release: $remote_version (current: $cur)');
    expect(syncAgent).toContain([
      'if [ "$version_comparison" = "older" ]; then',
      '    log "Ignoring older channel release: $remote_version (current: $cur)"',
      '    rm -f "$UPDATE_MARKER" "$UPDATE_ERROR_MARKER"',
      '    return 0',
      '  fi',
    ].join('\n'));
  });

  it('sync agent installs bundled messaging systemd units during updates', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    expect(syncAgent).toContain('retire_legacy_symphony()');
    expect(syncAgent).toContain('sudo systemctl disable --now matrix-symphony.service');
    expect(syncAgent).not.toContain('write_symphony_env()');
    expect(syncAgent).toContain("sudo find \"$extract_dir/systemd\" -maxdepth 1 -name 'matrix-*.service'");
    expect(syncAgent).toContain('sudo systemctl daemon-reload');
    expect(syncAgent).toContain([
      'if [ -f "$extract_dir/systemd/matrix-sync-agent.service" ]; then',
      '      if sudo systemctl enable matrix-sync-agent.service; then',
      '        log "Sync agent service enabled"',
      '      else',
      '        log "WARN: failed to enable matrix-sync-agent.service"',
      '      fi',
      '    fi',
    ].join('\n'));
    expect(syncAgent).toContain('sudo systemctl enable matrix-code-server.service');
    expect(syncAgent).toContain('sudo systemctl start --no-block matrix-code-server.service || true');
    expect(syncAgent).toContain('sudo systemctl enable matrix-developer-tools.service');
    expect(syncAgent).toContain('sudo systemctl start --no-block matrix-developer-tools.service || true');
    expect(syncAgent).toContain('sudo systemctl enable matrix-vps-registration.service');
    expect(syncAgent).toContain('sudo systemctl start --no-block matrix-vps-registration.service || true');
    expect(syncAgent).toContain('Code-server runtime service enabled');
    expect(syncAgent).toContain('sudo systemctl enable matrix-code.service');
    expect(syncAgent).toContain('sudo systemctl start --no-block matrix-code.service || true');
    expect(syncAgent).toContain('Code editor service enabled');
    expect(syncAgent).toContain('Messaging runtimes missing; units installed but not enabled');
    expect(syncAgent).toContain('sudo systemctl enable matrix-homeserver.service matrix-bridge-telegram.service matrix-bridge-whatsapp.service');
    const daemonReload = syncAgent.indexOf('sudo systemctl daemon-reload');
    const gatewayStart = syncAgent.indexOf('sudo systemctl start matrix-gateway matrix-shell', daemonReload);
    const mainLoop = syncAgent.indexOf('# ── Main loop');
    const startupEnable = syncAgent.indexOf('sudo systemctl enable matrix-sync-agent.service', mainLoop);
    expect(daemonReload).toBeGreaterThan(-1);
    expect(gatewayStart).toBeGreaterThan(daemonReload);
    expect(startupEnable).toBeGreaterThan(mainLoop);
  });

  it('migrates customer backups to the platform broker before removing legacy R2 credentials', () => {
    const root = process.cwd();
    const matrixctl = readFileSync(join(root, 'distro/customer-vps/host-bin/matrixctl'), 'utf8');
    const broker = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-r2-broker.mjs'), 'utf8');
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const backupUnit = readFileSync(join(root, 'distro/customer-vps/systemd/matrix-db-backup.service'), 'utf8');

    expect(matrixctl).toContain('MATRIX_R2_BROKER_HELPER');
    expect(broker).toContain('/internal/containers/${encodeURIComponent(handle)}/sync/system');
    expect(broker).toContain('authorization: `Bearer ${token}`');
    expect(matrixctl).not.toContain('AWS_ACCESS_KEY_ID');
    expect(matrixctl).not.toContain('AWS_SECRET_ACCESS_KEY');
    expect(syncAgent).toContain('/opt/matrix/bin/matrixctl r2 broker-ready');
    expect(syncAgent).toContain('sudo rm -f -- /opt/matrix/env/r2.env');
    expect(syncAgent).toContain('reconcile_legacy_r2_credentials()');
    const startupReconcile = syncAgent.indexOf('reconcile_legacy_r2_credentials ||');
    const mainLoop = syncAgent.indexOf('while true; do', syncAgent.indexOf('# ── Main loop'));
    expect(startupReconcile).toBeGreaterThan(syncAgent.indexOf('recover_interrupted_update'));
    expect(startupReconcile).toBeLessThan(mainLoop);
    expect(syncAgent).toContain('maybe_reconcile_legacy_r2_credentials()');
    expect(syncAgent.indexOf('maybe_reconcile_legacy_r2_credentials ||', mainLoop)).toBeGreaterThan(mainLoop);
    expect(syncAgent).toContain('MATRIX_LEGACY_R2_RETRY_INTERVAL_SECONDS:-300');
    expect(syncAgent).toContain('curl --fail --silent --max-time 5 "$HEALTH_URL"');
    expect(syncAgent).toContain('write_update_error "legacy_storage_credentials_remain"');
    expect(backupUnit).not.toContain('EnvironmentFile=-/opt/matrix/env/r2.env');
  });

  it('reports broker cleanup failures without replacing the primary operation error', () => {
    const broker = readFileSync(
      join(process.cwd(), 'distro/customer-vps/host-bin/matrix-r2-broker.mjs'),
      'utf8',
    );

    expect(broker).toContain("logCleanupFailure('multipart abort')");
    expect(broker).toContain("logCleanupFailure('download handle close')");
    expect(broker).toContain("logCleanupFailure('temporary download removal')");
    expect(broker).toContain('throw error;');
    expect(broker).not.toContain('cleanupError.message');
  });

  it('bounds the terminal user-manager reload before app replacement', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    const reloadStart = syncAgent.indexOf('reload_terminal_user_manager()');
    const appInstall = syncAgent.indexOf('write_update_phase app-install');
    const reloadBody = syncAgent.slice(reloadStart, syncAgent.indexOf('\n}', reloadStart));

    expect(reloadStart).toBeGreaterThanOrEqual(0);
    expect(reloadStart).toBeLessThan(appInstall);
    expect(reloadBody).toContain('/usr/bin/timeout --signal=KILL 30');
    expect(reloadBody).toContain('systemctl --user daemon-reload');
  });

  it('schedules optional Hermes reconciliation only after the release commits', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const installer = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-install-hermes'), 'utf8');
    const commitIndex = syncAgent.indexOf('if commit_release_metadata; then');
    const markIndex = syncAgent.indexOf('mark_hermes_reconciliation_pending "$version"', commitIndex);
    const restartIndex = syncAgent.indexOf('reconcile_hermes_release ||', markIndex);

    expect(syncAgent).toContain('if [ -f "/etc/systemd/system/matrix-hermes.service" ]; then');
    expect(syncAgent).toContain('sudo systemctl enable matrix-hermes.service');
    expect(syncAgent).toContain('sudo systemctl restart --no-block matrix-hermes.service');
    expect(commitIndex).toBeGreaterThan(-1);
    expect(markIndex).toBeGreaterThan(commitIndex);
    expect(restartIndex).toBeGreaterThan(markIndex);
    expect(installer).toContain('install-hermes-matrix-skills.sh');
    expect(syncAgent).not.toContain('MATRIX_SKILL_TARGETS=hermes');
  });

  it('sync agent periodically cleans stale local bundle artifacts', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    expect(syncAgent).toContain('readonly STAGING_ARTIFACT_TTL_SECONDS="${MATRIX_STAGING_ARTIFACT_TTL_SECONDS:-86400}"');
    expect(syncAgent).toContain('readonly STAGING_CLEANUP_INTERVAL_SECONDS="${MATRIX_STAGING_CLEANUP_INTERVAL_SECONDS:-3600}"');
    expect(syncAgent).toContain("find \"$STAGING_DIR\" -mindepth 1 -maxdepth 1 \\( -name 'failed-*' -o -name 'bundle-*' \\) -print0");
    expect(syncAgent).toContain('maybe_clean_staging');
    expect(syncAgent).toContain('clean_staging || true');
    expect(syncAgent).toContain('last_staging_cleanup="$(date +%s)"');
  });

  it('sync agent recreates missing update staging before startup cleanup', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const startup = syncAgent.slice(syncAgent.indexOf('log "Started for ${MATRIX_MACHINE_ID}'));
    const stagingBootstrap = startup.indexOf(
      'sudo /usr/bin/install -d -o matrix -g matrix -m 0755 -- "$STAGING_DIR"',
    );
    const cleanup = startup.indexOf('clean_staging');

    expect(stagingBootstrap).toBeGreaterThan(-1);
    expect(cleanup).toBeGreaterThan(stagingBootstrap);
  });

  it('sync agent reports low disk update failures and supports safe repair cleanup', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    expect(syncAgent).toContain('readonly UPDATE_ERROR_MARKER="$APP_DIR/.update-error.json"');
    expect(syncAgent).toContain('readonly UPDATE_REPAIR_TRIGGER="$APP_DIR/.update-repair-now"');
    expect(syncAgent).toContain('readonly UPDATE_FREE_BUFFER_KB="${MATRIX_UPDATE_FREE_BUFFER_KB:-1048576}"');
    expect(syncAgent).toContain('readonly UPDATE_EXPANSION_FACTOR="${MATRIX_UPDATE_EXPANSION_FACTOR:-8}"');
    expect(syncAgent).toContain('write_update_error()');
    expect(syncAgent).toContain('write_update_error "insufficient_disk_space"');
    expect(syncAgent).toContain('ERROR: insufficient disk space for update');
    expect(syncAgent).toContain('perform_update_repair()');
    expect(syncAgent).toContain('df -Pk /tmp');
    expect(syncAgent).toContain('WARN: /tmp and update staging are on different filesystems');
    expect(syncAgent).toContain("find /tmp -xdev -user matrix -type f -mtime +1 \\( -name '*.so' -o -path '/tmp/node-compile-cache/*' \\)");
    expect(syncAgent).toContain('sudo rm -f "$UPDATE_REPAIR_TRIGGER"');
    expect(syncAgent).toContain('Repair complete; retrying pending update');
  });

  it('sync agent persists bounded errors for destructive update phase failures', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const recoveryLibrary = readFileSync(
      join(root, 'distro/customer-vps/host-bin/matrix-sync-agent-recovery'),
      'utf8',
    );

    expect(syncAgent).toContain('write_update_error "checksum_mismatch"');
    expect(syncAgent).toContain('write_update_error "bundle_extract_failed"');
    expect(syncAgent).toContain('write_update_error "bundle_layout_invalid"');
    expect(syncAgent).toContain('write_update_error "terminal_runtime_install_failed"');
    expect(syncAgent).toContain('write_update_error "pre_install_service_stop_failed"');
    expect(syncAgent).toContain('write_update_error "post_install_service_start_failed"');
    expect(syncAgent).toContain('write_update_error "post_install_host_bin_failed"');
    expect(syncAgent).toContain('verification_error_code="post_install_health_failed"');
    expect(syncAgent).toContain('verification_error_code="post_install_runtime_version_mismatch"');
    expect(syncAgent).toContain('write_update_error "post_install_rollback_failed"');
    expect(syncAgent).toContain('write_update_error "apply_failed"');
    expect(recoveryLibrary).toContain('write_update_error "apply_interrupted"');
    expect(syncAgent).toContain('temp="$(mktemp "$APP_DIR/.update-error.json.XXXXXX")" || return 1');
    expect(syncAgent).toContain('python3 - "$temp" "$code" "$message" "$version" "$available_kb" "$required_kb"');
    expect(syncAgent).toContain('if ! mv -fT "$temp" "$UPDATE_ERROR_MARKER"; then');
    expect(syncAgent).toContain('readonly UPDATE_PHASE_MARKER="$STAGING_DIR/update-phase"');
    expect(syncAgent).toContain('write_update_phase download');
    expect(syncAgent).toContain('write_update_phase verify');
    expect(syncAgent).toContain('write_update_phase extract');
    expect(syncAgent).toContain('write_update_phase terminal-runtime');
    expect(syncAgent).toContain('write_update_phase app-install');
    expect(syncAgent).toContain('write_update_phase host-bin');
    expect(syncAgent).toContain('write_update_phase health');
    expect(syncAgent).toContain('recover_interrupted_update');
    expect(syncAgent).toContain('run_apply_update');

    const hostBinFailure = syncAgent.indexOf('log "ERROR: host-bin installation failed — rolling back"');
    const hostBinRollback = syncAgent.indexOf('if do_rollback false; then', hostBinFailure);
    const durableHostBinError = syncAgent.indexOf('write_update_error "post_install_host_bin_failed"', hostBinFailure);
    expect(hostBinFailure).toBeGreaterThan(-1);
    expect(hostBinRollback).toBeGreaterThan(hostBinFailure);
    expect(durableHostBinError).toBeGreaterThan(hostBinRollback);

    const healthFailure = syncAgent.indexOf('log "ERROR: health check failed — rolling back"');
    const healthRollback = syncAgent.indexOf('if do_rollback false; then', healthFailure);
    const durableHealthError = syncAgent.indexOf(
      'write_update_error "$verification_error_code" "$verification_error_message"',
      healthFailure,
    );
    expect(healthFailure).toBeGreaterThan(-1);
    expect(healthRollback).toBeGreaterThan(healthFailure);
    expect(durableHealthError).toBeGreaterThan(healthRollback);
  });

  it('sync agent refuses to replace the app until runtime services are confirmed stopped', () => {
    const source = extractSyncAgentFunction('stop_runtime_services');
    const setup = `
log() { :; }
sudo() { "$@"; }
systemctl() {
  if [ "$1" = stop ]; then return "${'$'}{STOP_STATUS:-0}"; fi
  if [ "$1" = show ]; then printf '%s\\n' "${'$'}{SERVICE_STATE:-inactive}"; return 0; fi
  return 1
}`;

    const stopped = runSyncAgentFunction(source, 'stop_runtime_services', setup);
    expect(stopped.status, stopped.stderr || stopped.stdout).toBe(0);

    const stopFailed = runSyncAgentFunction(
      source,
      'STOP_STATUS=1 stop_runtime_services',
      setup,
    );
    expect(stopFailed.status).not.toBe(0);

    const stillActive = runSyncAgentFunction(
      source,
      'SERVICE_STATE=active stop_runtime_services',
      setup,
    );
    expect(stillActive.status).not.toBe(0);
  });

  it('sync agent requires the new gateway process to report the expected running version', () => {
    const source = extractSyncAgentFunction('running_gateway_version');
    const setup = `
readonly HEALTH_URL="http://127.0.0.1:4000/health"
curl() { printf '%s\\n' "${'$'}{HEALTH_RESPONSE}"; }
json_field() { python3 -c "import json,sys; print(json.load(sys.stdin).get(sys.argv[1],''))" "$2" <<< "$1"; }`;

    const matching = runSyncAgentFunction(
      source,
      'HEALTH_RESPONSE=\'{"status":"ok","runningVersion":"v2026.08.19-1002"}\' running_gateway_version',
      setup,
    );
    expect(matching.status, matching.stderr || matching.stdout).toBe(0);
    expect(matching.stdout.trim()).toBe('v2026.08.19-1002');

    const legacy = runSyncAgentFunction(
      source,
      'HEALTH_RESPONSE=\'{"status":"ok"}\' running_gateway_version',
      setup,
    );
    expect(legacy.status, legacy.stderr || legacy.stdout).toBe(0);
    expect(legacy.stdout.trim()).toBe('');
  });

  it('verifies running identity before committing installed release metadata', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const stopCall = syncAgent.indexOf('if ! stop_runtime_services; then');
    const appBackup = syncAgent.indexOf('sudo rm -rf "$APP_DIR.rollback"');
    const versionProbe = syncAgent.indexOf('observed_running_version="$(running_gateway_version)"');
    const metadataCommit = syncAgent.indexOf('if commit_release_metadata; then');

    expect(stopCall).toBeGreaterThan(-1);
    expect(stopCall).toBeLessThan(appBackup);
    expect(versionProbe).toBeGreaterThan(appBackup);
    expect(versionProbe).toBeLessThan(metadataCommit);
  });

  it('keeps explicit update triggers durable until the apply phase is recorded', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    const triggerBranch = syncAgent.indexOf('if [ -f "$UPDATE_TRIGGER" ]; then');
    const prepareTriggeredUpdate = syncAgent.indexOf('if prepare_triggered_update; then', triggerBranch);
    const earlyTriggerRemoval = syncAgent.indexOf('consume_update_trigger', triggerBranch);
    const preparePhase = syncAgent.indexOf('write_update_phase prepare');
    const durableTriggerRemoval = syncAgent.indexOf('consume_update_trigger || return 1', preparePhase);

    expect(syncAgent).toContain('sudo rm -f -- "$UPDATE_TRIGGER"');
    expect(syncAgent).toContain('if [ "$trigger_source" = explicit ]; then');
    expect(syncAgent).toContain('run_apply_update explicit');
    expect(triggerBranch).toBeGreaterThan(-1);
    expect(prepareTriggeredUpdate).toBeGreaterThan(triggerBranch);
    expect(earlyTriggerRemoval === -1 || earlyTriggerRemoval > prepareTriggeredUpdate).toBe(true);
    expect(preparePhase).toBeGreaterThan(-1);
    expect(durableTriggerRemoval).toBeGreaterThan(preparePhase);
  });

  it('binds explicit immutable update requests to the fetched release version', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    const requestedVersion = syncAgent.indexOf('requested_version="$target"');
    const targetMismatch = syncAgent.indexOf('[ "$remote_version" = "$requested_version" ]');
    const durableError = syncAgent.indexOf('write_update_error "update_target_mismatch"');
    const preparedMarker = syncAgent.indexOf('write_prepared_update_marker "$manifest"');

    expect(requestedVersion).toBeGreaterThan(-1);
    expect(targetMismatch).toBeGreaterThan(requestedVersion);
    expect(durableError).toBeGreaterThan(targetMismatch);
    expect(preparedMarker).toBeGreaterThan(durableError);
  });

  it('treats a clean explicit request for the installed immutable version as idempotent', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8').replace(/# BEGIN update request rejection library loader[\s\S]*?# END update request rejection library loader/, readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-update-request-rejection'), 'utf8'));

    const sameVersionGuard = syncAgent.indexOf('requested_update_is_already_current()');
    const interruptedPhaseGuard = syncAgent.indexOf('[ ! -e "$UPDATE_PHASE_MARKER" ]', sameVersionGuard);
    const durableErrorGuard = syncAgent.indexOf('[ ! -e "$UPDATE_ERROR_MARKER" ]', interruptedPhaseGuard);
    const idempotentLog = syncAgent.indexOf(
      'Exact requested version is already installed; consuming idempotent request',
      durableErrorGuard,
    );
    const targetCleanup = syncAgent.indexOf('rm -f "$UPDATE_CHANNEL_FILE" "$UPDATE_VERSION_FILE"', idempotentLog);
    const triggerCleanup = syncAgent.indexOf('consume_update_trigger', idempotentLog);

    expect(sameVersionGuard).toBeGreaterThan(-1);
    expect(interruptedPhaseGuard).toBeGreaterThan(sameVersionGuard);
    expect(durableErrorGuard).toBeGreaterThan(interruptedPhaseGuard);
    expect(idempotentLog).toBeGreaterThan(durableErrorGuard);
    expect(targetCleanup).toBeGreaterThan(idempotentLog);
    expect(triggerCleanup).toBeGreaterThan(targetCleanup);
    expect(idempotentLog).toBeLessThan(syncAgent.indexOf('write_update_phase prepare'));
  });

  it('reapplies an exact-version bundle when its immutable terminal generation is incomplete', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8').replace(/# BEGIN update request rejection library loader[\s\S]*?# END update request rejection library loader/, readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-update-request-rejection'), 'utf8'));

    const readinessGuard = syncAgent.indexOf('installed_terminal_runtime_is_ready()');
    const markerGuard = syncAgent.indexOf('[ -f "$marker" ] && [ ! -L "$marker" ]', readinessGuard);
    const generationGuard = syncAgent.indexOf('[ -d "$generation_dir" ] && [ ! -L "$generation_dir" ]', markerGuard);
    const assetLoop = syncAgent.indexOf(
      'for asset in matrix-terminal-user-keeper.mjs matrix-terminal-attach.mjs',
      generationGuard,
    );
    const assetGuard = syncAgent.indexOf(
      '[ -f "$generation_dir/$asset" ] && [ ! -L "$generation_dir/$asset" ]',
      assetLoop,
    );
    const zellijGuard = syncAgent.indexOf('[ -x "$generation_dir/zellij" ]', assetGuard);
    const digestGuard = syncAgent.indexOf('[ "$actual_generation" = "$generation" ]', zellijGuard);
    const sameVersionGuard = syncAgent.indexOf('requested_update_is_already_current()');
    const readinessCall = syncAgent.indexOf('installed_terminal_runtime_is_ready || return 1', sameVersionGuard);

    expect(readinessGuard).toBeGreaterThan(-1);
    expect(markerGuard).toBeGreaterThan(readinessGuard);
    expect(generationGuard).toBeGreaterThan(markerGuard);
    expect(assetLoop).toBeGreaterThan(generationGuard);
    expect(assetGuard).toBeGreaterThan(assetLoop);
    expect(zellijGuard).toBeGreaterThan(assetGuard);
    expect(digestGuard).toBeGreaterThan(zellijGuard);
    expect(readinessCall).toBeGreaterThan(sameVersionGuard);
  });

  it('securely bootstraps an incomplete terminal runtime before privileged helper use', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    const bootstrap = syncAgent.indexOf('install_terminal_runtime_bootstrap_helpers()');
    const boundedNames = syncAgent.indexOf(
      'for name in matrix-terminal-generation-id matrix-terminal-generation-gc.py',
      bootstrap,
    );
    const sourceGuard = syncAgent.indexOf(
      '[ -f "$source" ] && [ ! -L "$source" ] || return 1',
      boundedNames,
    );
    const rootOwnedInstall = syncAgent.indexOf(
      'sudo install -o root -g root -m 0755 "$source" "$incoming"',
      sourceGuard,
    );
    const atomicMove = syncAgent.indexOf('sudo mv -Tf "$incoming" "$destination"', rootOwnedInstall);
    const bootstrapCall = syncAgent.indexOf(
      'install_terminal_runtime_bootstrap_helpers "$extract_dir/bin"',
      atomicMove,
    );
    const runtimePhase = syncAgent.indexOf('write_update_phase terminal-runtime', bootstrapCall);
    const installRuntime = syncAgent.indexOf('install_terminal_runtime_payload "$extract_dir"', runtimePhase);
    const hostBinInstall = syncAgent.indexOf('install_host_bin_payload "$extract_dir/bin"');

    expect(bootstrap).toBeGreaterThan(-1);
    expect(boundedNames).toBeGreaterThan(bootstrap);
    expect(sourceGuard).toBeGreaterThan(boundedNames);
    expect(rootOwnedInstall).toBeGreaterThan(sourceGuard);
    expect(atomicMove).toBeGreaterThan(rootOwnedInstall);
    expect(bootstrapCall).toBeGreaterThan(atomicMove);
    expect(runtimePhase).toBeGreaterThan(bootstrapCall);
    expect(installRuntime).toBeGreaterThan(runtimePhase);
    expect(hostBinInstall).toBeGreaterThan(installRuntime);
  });

  it('sync agent refreshes immutable metadata and resumes one bounded bundle download', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    expect(syncAgent).toContain('download_bundle()');
    expect(syncAgent).toContain('for attempt in 1 2; do');
    expect(syncAgent).toContain('/usr/bin/timeout --signal=KILL 1800 curl');
    expect(syncAgent).toContain('continue_args=(--continue-at -)');
    expect(syncAgent).toContain('fetch_manifest "$(release_url_for_version "$version")"');
    expect(syncAgent).toContain('[ "$refreshed_version" = "$version" ]');
    expect(syncAgent).toContain('[ "$refreshed_sha256" = "$expected_sha256" ]');
    expect(syncAgent).toContain('[ "$refreshed_size" = "$expected_size" ]');
    expect(syncAgent).toContain('write_update_error "download_metadata_changed"');
    expect(syncAgent).toContain('write_update_error "download_failed"');
    expect(syncAgent).toContain('download_bundle "$version" "$sha256" "$(json_field "$manifest" size)" "$bundle_url" "$bundle_file"');
  });

  it('sync agent publishes coarse bootstrap evidence before entering its polling loop', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(
      join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'),
      'utf8',
    );
    const build = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');
    const helper = 'matrix-write-bootstrap-attestation';
    const invocation = syncAgent.indexOf('sudo -- "$BOOTSTRAP_ATTESTATION_WRITER"');
    const mainLoop = syncAgent.indexOf('# ── Main loop');

    expect(syncAgent).toContain(`readonly BOOTSTRAP_ATTESTATION_WRITER="$BIN_DIR/${helper}"`);
    expect(invocation).toBeGreaterThan(-1);
    expect(invocation).toBeLessThan(mainLoop);
    expect(syncAgent).toContain('WARN: bootstrap attestation unavailable');
    expect(build).toContain(`"$STAGE_DIR/bin/${helper}"`);
  });

  it('sync agent replaces the app tree with root permissions', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    expect(syncAgent).toContain('sudo rm -rf "$APP_DIR.rollback"');
    expect(syncAgent).toContain('sudo mv "$APP_DIR" "$APP_DIR.rollback"');
    expect(syncAgent).toContain('sudo mv "$extract_dir/app" "$APP_DIR"');
    expect(syncAgent).toContain('sudo chown -R matrix:matrix "$APP_DIR"');
    expect(syncAgent).toContain('echo "$version" | sudo tee "$VERSION_FILE" >/dev/null');
    expect(syncAgent).toContain('sudo rm -f -- "$UPDATE_TRIGGER"');
    expect(syncAgent).toContain('prepare_triggered_update');
    expect(syncAgent).toContain('restart_sync_agent_after_update');
    expect(syncAgent).toContain('sudo systemctl restart --no-block matrix-sync-agent.service');
    expect(syncAgent).toContain('release_url_for_version');
    expect(syncAgent).toContain('release_url_for_channel');
    expect(syncAgent).toContain('default_update_channel');
    expect(syncAgent).toContain('channel="$(default_update_channel)"');
    expect(syncAgent).toContain('marker_channel="$(json_field "$manifest" channel)"');
    expect(syncAgent).toContain('prepared release metadata missing');
    expect(syncAgent).toContain('url="$(manifest_url)"');
    expect(syncAgent).toContain('No update available on ${target} — nothing to apply');
    expect(syncAgent).toContain('Requested release metadata fetch failed — skipping apply');
    expect(syncAgent).toContain('readonly RELEASE_FILE="/opt/matrix/release.json"');
    expect(syncAgent).toContain('stage_release_metadata "$extract_dir/release.json" "$version"');
    expect(syncAgent).toContain('commit_release_metadata');
    expect(syncAgent).toContain('rm -f "$UPDATE_MARKER"');
    expect(syncAgent).toContain('Update failed — will retry on next trigger');
    expect(syncAgent).toContain('Update (via SIGUSR1) failed — will retry on next trigger');
    expect(syncAgent).toContain('PLATFORM_INTERNAL_URL:-https://app.matrix-os.com');
    expect(syncAgent).toContain('sudo rm -f "$ROLLBACK_TRIGGER"');
    expect(syncAgent).toContain('return 0');
    expect(syncAgent).toContain('for _ in $(seq 1 18); do');
  });

  it('publishes installed release metadata only after the candidate app passes health', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const recoveryLibrary = readFileSync(
      join(root, 'distro/customer-vps/host-bin/matrix-sync-agent-recovery'),
      'utf8',
    );

    const stageFunction = syncAgent.indexOf('stage_release_metadata()');
    const stagedInstall = syncAgent.indexOf(
      'sudo install -o root -g matrix -m 0644 "$source" "$incoming"',
      stageFunction,
    );
    const appReplacement = syncAgent.indexOf('sudo mv "$extract_dir/app" "$APP_DIR"');
    const healthPassed = syncAgent.indexOf('if [ "$healthy" = true ]; then');
    const releaseCommit = syncAgent.indexOf('commit_release_metadata', healthPassed);
    const installedLog = syncAgent.indexOf('Updated release metadata', releaseCommit);

    expect(stageFunction).toBeGreaterThan(-1);
    expect(stagedInstall).toBeGreaterThan(stageFunction);
    expect(stagedInstall).toBeLessThan(appReplacement);
    expect(releaseCommit).toBeGreaterThan(healthPassed);
    expect(installedLog).toBeGreaterThan(releaseCommit);
    expect(syncAgent.slice(appReplacement, healthPassed)).not.toContain(
      'sudo install -o root -g matrix -m 0644 "$extract_dir/release.json" "$RELEASE_FILE"',
    );
    expect(syncAgent).toContain('write_update_error "post_install_release_metadata_failed"');
    expect(recoveryLibrary).toContain('rollback_release_metadata_is_ready "$APP_DIR.rollback"');
    expect(syncAgent).toContain('restore_rollback_release_metadata');
  });

  it('sync agent atomically replaces host-bin scripts without truncating itself', () => {
    const root = process.cwd();
    const syncAgent = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');

    expect(syncAgent).toContain('install_host_bin_payload()');
    expect(syncAgent).toContain('sudo install -o root -g root -m 0755 "$source" "$incoming"');
    expect(syncAgent).toContain('sudo mv -Tf "$incoming" "$destination"');
    expect(syncAgent).toContain('install_host_bin_payload "$extract_dir/bin"');
    expect(syncAgent).not.toContain('sudo find "$extract_dir/bin" -maxdepth 1 -type f -exec cp -a {} "$BIN_DIR/" \\;');
  });

  it('verifies the rotation dependency during in-place host updates', () => {
    const syncAgent = readFileSync(join(process.cwd(), 'distro/customer-vps/host-bin/matrix-sync-agent'), 'utf8');
    const install = syncAgent.indexOf('install_host_bin_payload "$extract_dir/bin"');
    const prerequisites = syncAgent.indexOf('sudo /usr/bin/timeout --kill-after=30 1800 "$BIN_DIR/matrix-prepare-host-prerequisites"', install);
    const services = syncAgent.indexOf('log "Installed systemd units"', install);
    expect(prerequisites).toBeGreaterThan(install);
    expect(services).toBeGreaterThan(prerequisites);
  });

  it('gateway launcher leaves registration to the independent host service', () => {
    const root = process.cwd();
    const launcher = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-gateway'), 'utf8');
    const registrationClient = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-register-vps'), 'utf8');

    expect(launcher).not.toContain('MATRIX_PLATFORM_REGISTER_URL');
    expect(launcher).not.toContain('MATRIX_REGISTER_CLIENT');
    expect(launcher).not.toContain('MATRIX_REGISTRATION_TOKEN');
    expect(launcher).not.toContain('registration.env');
    expect(registrationClient).toContain('MATRIX_PLATFORM_REGISTER_URL');
    expect(registrationClient).toContain('/hetzner/v1/metadata/instance-id');
    expect(registrationClient).toContain('/hetzner/v1/metadata/public-ipv4');
    expect(registrationClient).toContain('/vps/register');
    expect(registrationClient).toContain('curl --fail --silent --show-error --max-time 10');
    expect(registrationClient).toContain('MATRIX_REGISTRATION_TOKEN');
    expect(registrationClient).toContain('runtime_ready()');
    expect(registrationClient).toContain('selected_developer_tools_settled()');
    expect(registrationClient).toContain('/api/terminal/health');
    expect(registrationClient).toContain('/var/lib/matrix-developer-tools/installed-tools');
    expect(registrationClient).toContain('/var/lib/matrix-developer-tools/failed-tools');
    expect(registrationClient).toContain('grep -qxF "$tool" "$failed_file" && continue');
    expect(registrationClient).toContain('authorization: Bearer ${MATRIX_AUTH_TOKEN}');
    expect(registrationClient).toContain('if ! runtime_ready; then');
    expect(registrationClient).not.toContain('MATRIX_OPTIONAL_TOOLS_START_DELAY_SECONDS');
    expect(launcher).toContain('/opt/matrix/app/node_modules/.bin');
    expect(launcher).toContain('matrix_prepend_path_once "/opt/matrix/app/node_modules/.bin"');
    expect(launcher).toContain('export DATABASE_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:5432/${POSTGRES_DB}"');
    expect(launcher).toContain('sync_bundled_home_assets');
    expect(launcher).toContain('sync-matrix-agent-skills.sh');
    expect(launcher).toContain('MATRIX_SKILL_TARGETS=matrix,claude,codex');
    expect(launcher).toContain('matrix-sync-bundled-home-assets');
    expect(launcher).toContain('MATRIX_SYNC_BUNDLED_HOME_ASSETS');
    expect(launcher).toMatch(
      /else\s+echo "matrix-gateway: bundled home sync script not executable: \$sync_script" >&2\s+return 1\s+fi/
    );
    expect(launcher).toContain('cd "$APP_DIR"');
    expect(launcher).not.toContain('cp -a "$bundled_home/." "$MATRIX_HOME"');
    expect(launcher).not.toContain('rm -rf "$dst_app/$path"');
    expect(launcher).not.toContain('desktop.json');
    expect(launcher).not.toContain('theme.json');
    expect(launcher).not.toContain('system/wallpapers');
  });

  it('restore script resolves matrixctl from the installed host bin directory', () => {
    const root = process.cwd();
    const restore = readFileSync(join(root, 'distro/customer-vps/matrix-restore.sh'), 'utf8');

    expect(restore).toContain('if /opt/matrix/bin/matrixctl r2 exists "$key"; then');
    expect(restore).toContain('check_r2_exists system/vps-meta.json "VPS metadata"');
    expect(restore).toContain('latest_pointer_key="system/db/latest"');
    expect(restore).toContain('/opt/matrix/bin/matrixctl r2 get "$latest_pointer_key" "$latest_file"');
  });

  it('platform Cloud Run workflow smokes signed host bundle URLs before promotion', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('curl --fail --silent --show-error --max-time 10 "$CANDIDATE_URL/health"');
    expect(workflow).toContain(
      '$CANDIDATE_URL/system-bundles/channels/${CUSTOMER_VPS_IMAGE_VERSION}.json',
    );
    expect(workflow).not.toContain('$CANDIDATE_URL/system-bundles/channels/dev.json');
    expect(workflow).toContain("jq -r '.url // empty'");
    expect(workflow).toContain('sync_bucket="$(gcloud secrets versions access latest --secret=r2-bucket)"');
    expect(workflow).toContain('bundle_bucket="$(gcloud secrets versions access latest --secret=r2-bundles-bucket)"');
    expect(workflow).toContain('CUSTOMER_VPS_TLS_VERIFY=false');
    expect(workflow).toContain('MATRIX_BILLING_PROVIDER=stripe');
    expect(workflow).toContain('Dedicated host bundle bucket secret matches the sync bucket secret; refusing to promote.');
    expect(workflow).toContain('grep -Fq -- "$sync_bucket"');
    expect(workflow).toContain('Candidate host bundle signer returned the configured sync bucket; refusing to promote.');
    expect(workflow).toContain("grep -Fq 'r2.cloudflarestorage.com'");
    expect(workflow).toContain('Candidate host bundle signer returned a native R2 URL outside the bundle bucket; refusing to promote.');
    expect(workflow).toContain('curl --fail --silent --show-error --max-time 20 --range 0-0 "$bundle_url"');
    expect(workflow).toContain('R2_ENDPOINT=r2-endpoint:latest');
    expect(workflow).toContain('PLATFORM_BACKGROUND_WORKERS_ENABLED=false');
    // Background workers run only in the dedicated worker service, whose manifest
    // the renderer flips to "true" (asserted in worker-deployment.test.ts).
    expect(workflow).not.toContain('PLATFORM_BACKGROUND_WORKERS_ENABLED=true');
    expect(workflow).toContain('node scripts/render-platform-worker-service.mjs "$worker_service"');
    expect(workflow).toContain('$CANDIDATE_URL/vps/storage-check');
    expect(workflow).toContain('PRODUCTION_REVISION');
    expect(workflow).toContain('--to-revisions "$PRODUCTION_REVISION=100"');
  });
});
