import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { enqueuePinnedHostUpdate, readManagedHostUpdateState } from '../../../packages/gateway/src/pinned-host-update.js';

it('rejects a trusted-origin digest that differs from the platform pin for the same version', () => {
  const root = mkdtempSync(join(tmpdir(), 'metal-pinned-update-'));
  const version = 'v2026.12.07-3935';
  const expected = 'a'.repeat(64);
  try {
    const marker = join(root, 'update-available.json');
    writeFileSync(marker, JSON.stringify({ version }));
    const verify = (sha256: string) => spawnSync('bash', ['-c', `
UPDATE_MARKER="$1"
log() { :; }
release_url_for_version() { echo "$1"; }
source distro/customer-vps/host-bin/matrix-update-manifest
fetch_manifest() { printf '%s' "$MANIFEST"; }
load_trusted_apply_manifest "$2" "$3"
`, 'verify', marker, version, expected], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, MANIFEST: JSON.stringify({ version, sha256, size: 100, url: 'https://bundles.example.test/archive' }) },
    });
    expect(verify(expected).status).toBe(0);
    expect(verify('b'.repeat(64)).status).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps the gateway request visible until the sync agent verifies and finishes the apply', async () => {
  const root = mkdtempSync(join(tmpdir(), 'metal-pinned-agent-'));
  const version = 'v2026.12.07-3935';
  const expectedSha256 = 'a'.repeat(64);
  try {
    const target = { version, expectedSha256, allowRollback: false, expiresAt: Date.now() + 55_000 };
    expect(await enqueuePinnedHostUpdate(target, root)).toBe('unavailable');
    writeFileSync(join(root, 'pinned-update-capable'), '');
    expect(await readManagedHostUpdateState(root)).toBe('idle');
    expect(await enqueuePinnedHostUpdate({ ...target, expiresAt: Date.now() - 1 }, root)).toBe('unavailable');
    expect((await Promise.all([enqueuePinnedHostUpdate(target, root), enqueuePinnedHostUpdate(target, root)])).sort())
      .toEqual(['accepted', 'busy']);
    expect(await readManagedHostUpdateState(root)).toBe('busy');

    const result = spawnSync('bash', ['-ec', `
PINNED_UPDATE_REQUEST="$1/pinned-update.json"
source distro/customer-vps/host-bin/matrix-update-manifest
log() { :; }
release_url_for_version() { echo "$1"; }
fetch_manifest() { printf '%s' "$MANIFEST"; }
run_apply_update() {
  test -f "$PINNED_UPDATE_REQUEST" && test "$1" = pinned && test "$4" = false || return 1
  load_trusted_apply_manifest "$2" "$3" >/dev/null || return 1
  printf '%s %s\\n' "$2" "$3"
}
restart_sync_agent_after_update() { test ! -e "$PINNED_UPDATE_REQUEST"; }
process_pinned_host_update
`, 'apply', root], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, MANIFEST: JSON.stringify({ version, sha256: expectedSha256, size: 100, url: 'https://bundles.example.test/archive' }) },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(`${version} ${expectedSha256}`);
    expect(await readManagedHostUpdateState(root)).toBe('idle');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  { proof: undefined, verification: '204', applied: false },
  { proof: 'c'.repeat(64), verification: '403', applied: false },
  { proof: 'c'.repeat(64), verification: '204', applied: true },
])('rechecks staged rollback authority before applying ($verification, applied=$applied)', async ({ proof, verification, applied }) => {
  const root = mkdtempSync(join(tmpdir(), 'metal-rollback-agent-'));
  const pin = { version: 'v2026.12.07-3935', expectedSha256: 'a'.repeat(64),
    allowRollback: true, expiresAt: Date.now() + 55_000, rollbackProof: proof,
    rollbackAttemptId: '4d19aa8f-43dd-45ff-bbd8-bdbf5bf27beb' };
  const machineId = 'c0d0e01c-d34a-4464-b31a-e680ac093929';
  const handle = 'freeowner';
  try {
    writeFileSync(join(root, 'pinned-update-capable'), '');
    expect(await enqueuePinnedHostUpdate(pin, root)).toBe('accepted');
    const result = spawnSync('bash', ['-ec', `
PINNED_UPDATE_REQUEST="$1/pinned-update.json"
source distro/customer-vps/host-bin/matrix-update-manifest
log() { :; }
curl() {
  test "\${@: -1}" = https://platform.example.test/vps/managed-update/rollback/consume || return 1
  cat > "$PINNED_UPDATE_REQUEST.verification"
  printf '%s' "$VERIFICATION"
}
run_apply_update() { printf '%s %s %s %s' "$@"; }
restart_sync_agent_after_update() { test ! -e "$PINNED_UPDATE_REQUEST"; }
process_pinned_host_update
`, 'rollback', root], {
      encoding: 'utf8', timeout: 5000,
      env: { ...process.env, MATRIX_MACHINE_ID: machineId, MATRIX_HANDLE: handle, VERIFICATION: verification,
        PLATFORM_INTERNAL_URL: 'https://platform.example.test', UPGRADE_TOKEN: 'runtime-test-bearer' },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(applied ? `pinned ${pin.version} ${pin.expectedSha256} true` : '');
    const verificationFile = join(root, 'pinned-update.json.verification');
    if (proof) {
      expect(JSON.parse(readFileSync(verificationFile, 'utf8'))).toEqual({ ...pin, machineId, handle });
    } else {
      expect(existsSync(verificationFile)).toBe(false);
    }
    expect(await readManagedHostUpdateState(root)).toBe('idle');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
