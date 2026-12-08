import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SYNC_AGENT_PATH = 'distro/customer-vps/host-bin/matrix-sync-agent';
const RECOVERY_LIBRARY_PATH = 'distro/customer-vps/host-bin/matrix-sync-agent-recovery';

export function syncAgentHarnessSource(): string {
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
