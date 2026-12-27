import { describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

describe('start-platform-cloud-run.sh', () => {
  it('preserves production Clerk credentials in both children without local overrides', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'matrix-production-startup-'));
    const bin = join(fixture, 'bin');
    const log = join(fixture, 'children.jsonl');
    const ready = join(fixture, 'auth-ready');
    mkdirSync(bin);
    try {
      writeFileSync(join(bin, 'node'), `#!${process.execPath}
const fs = require('node:fs');
const authShell = process.argv.includes('node_modules/next/dist/bin/next');
const record = () => {
  fs.appendFileSync(process.env.FIXTURE_LOG, JSON.stringify({
    child: authShell ? 'auth-shell' : 'platform',
    secret: process.env.CLERK_SECRET_KEY,
    jwtKey: process.env.CLERK_JWT_KEY ?? null,
    bindHost: process.env.MATRIX_BIND_HOST ?? null,
    parityBuild: process.env.MATRIX_LOCAL_PARITY_BUILD ?? null,
  }) + '\\n');
  if (authShell) {
    fs.writeFileSync(process.env.FIXTURE_READY, 'ready', { flag: 'wx' });
    setInterval(() => {}, 1000);
  } else process.exit(7);
};
// Exercise asynchronous auth-shell initialization instead of relying on which
// child process the scheduler happens to run first.
if (authShell) setTimeout(record, 200);
else record();
`);
      // The probe must observe initialization, not merely that a child was forked.
      writeFileSync(join(bin, 'curl'), '#!/bin/sh\n[ -f "$FIXTURE_READY" ]\n');
      chmodSync(join(bin, 'node'), 0o755);
      chmodSync(join(bin, 'curl'), 0o755);
      const result = spawnSync('sh', [join(process.cwd(), 'scripts/start-platform-cloud-run.sh')], {
        encoding: 'utf8', timeout: 10_000,
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, FIXTURE_LOG: log, FIXTURE_READY: ready,
          CLERK_SECRET_KEY: 'fixture-production-key', AUTH_SHELL_ENABLED: 'true',
          AUTH_SHELL_CLERK_SECRET_KEY: undefined, CLERK_JWT_KEY: undefined,
          MATRIX_BIND_HOST: undefined, MATRIX_LOCAL_PARITY_BUILD: undefined,
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(7);
      const children = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(children).toEqual([
        { child: 'auth-shell', secret: 'fixture-production-key', jwtKey: null, bindHost: null, parityBuild: null },
        { child: 'platform', secret: 'fixture-production-key', jwtKey: null, bindHost: null, parityBuild: null },
      ]);
    } finally { rmSync(fixture, { recursive: true, force: true }); }
  });

  it('waits for the auth shell before starting the platform server', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/start-platform-cloud-run.sh'), 'utf8');

    expect(script).toContain('AUTH_SHELL_READY_TIMEOUT_SEC');
    expect(script).toContain('AUTH_SHELL_READY_PATH:-/icon-192.png');
    expect(script).toContain('curl --fail --silent --show-error --max-time 2');
    expect(script).toContain('http://127.0.0.1:$auth_shell_port$auth_shell_ready_path');
    expect(script).not.toContain('http://127.0.0.1:$auth_shell_port/sign-in');
    expect(script).toContain('*) auth_shell_ready_path="/$auth_shell_ready_path" ;;');

    const authStartIndex = script.indexOf('node node_modules/next/dist/bin/next start shell');
    const readinessIndex = script.indexOf('if ! wait_for_auth_shell; then');
    const platformStartIndex = script.indexOf('node --import=tsx packages/platform/dist/main.js');
    expect(authStartIndex).toBeGreaterThanOrEqual(0);
    expect(readinessIndex).toBeGreaterThan(authStartIndex);
    expect(platformStartIndex).toBeGreaterThan(readinessIndex);
  });

  it('can scope a local Clerk credential to the bundled auth shell', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/start-platform-cloud-run.sh'), 'utf8');

    expect(script).toContain('CLERK_SECRET_KEY="${AUTH_SHELL_CLERK_SECRET_KEY:-${CLERK_SECRET_KEY:-}}"');
    expect(script).toContain('if [ -n "${AUTH_SHELL_CLERK_SECRET_KEY:-}" ]; then');
    expect(script).toContain('unset CLERK_SECRET_KEY');
  });

  it('loads TypeScript workspace exports in the production platform process', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/start-platform-cloud-run.sh'), 'utf8');
    const dockerfile = readFileSync(join(root, 'Dockerfile.platform'), 'utf8');
    const platformPackage = JSON.parse(
      readFileSync(join(root, 'packages/platform/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

    expect(script).toContain('node --import=tsx packages/platform/dist/main.js');
    expect(dockerfile).toContain(
      'RUN node --import=tsx --input-type=module --eval "await import(\'@finnaai/matrix/mcp\')"',
    );
    expect(platformPackage.dependencies?.tsx).toBe('^4.21.0');
    expect(platformPackage.devDependencies?.tsx).toBeUndefined();
  });

  it('installs the readiness probe client in the platform runtime image', () => {
    const root = process.cwd();
    const dockerfile = readFileSync(join(root, 'Dockerfile.platform'), 'utf8');

    expect(dockerfile).toContain('ca-certificates');
    expect(dockerfile).toContain('curl');
  });

  it('packages compiled gateway integration modules used by platform startup', () => {
    const root = process.cwd();
    const dockerfile = readFileSync(join(root, 'Dockerfile.platform'), 'utf8');
    const platformStartup = readFileSync(join(root, 'packages/platform/src/platform-startup.ts'), 'utf8');

    expect(platformStartup).toContain("await bootstrapConnectApps(");
    const connectAppsStartup = readFileSync(join(root, 'packages/platform/src/connect-apps-startup.ts'), 'utf8');
    expect(connectAppsStartup).toContain("../../gateway/dist/integrations/routes.js");
    expect(connectAppsStartup).toContain("../../gateway/dist/integrations/pipedream.js");
    expect(connectAppsStartup).toContain("../../gateway/dist/platform-db.js");
    expect(platformStartup).toContain("../../gateway/dist/platform-db.js");
    expect(dockerfile).toContain("COPY packages/gateway/package.json packages/gateway/package.json");
    expect(dockerfile).toContain("COPY packages/kernel/package.json packages/kernel/package.json");
    expect(dockerfile).toContain("COPY packages/mcp-browser/package.json packages/mcp-browser/package.json");
    expect(dockerfile).toContain("COPY packages/sync-client/package.json packages/sync-client/package.json");
    expect(dockerfile).toContain(
      "RUN NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter '@matrix-os/gateway' build",
    );
    expect(dockerfile).toContain("/app/packages/gateway/dist ./packages/gateway/dist");
    expect(dockerfile).toContain("/app/packages/kernel/dist ./packages/kernel/dist");
    expect(dockerfile).toContain("/app/packages/gateway/package.json ./packages/gateway/package.json");
    expect(dockerfile).toContain("/app/packages/kernel/package.json ./packages/kernel/package.json");
    expect(dockerfile).toContain("/app/packages/mcp-browser/package.json ./packages/mcp-browser/package.json");
    expect(dockerfile).toContain("/app/packages/sync-client/package.json ./packages/sync-client/package.json");
  });

  it('packages shared contracts imported by the compiled platform server', () => {
    const root = process.cwd();
    const dockerfile = readFileSync(join(root, 'Dockerfile.platform'), 'utf8');
    const platformPackage = readFileSync(join(root, 'packages/platform/package.json'), 'utf8');

    expect(platformPackage).toContain('"@matrix-os/contracts": "workspace:*"');
    expect(dockerfile).toContain('COPY packages/contracts/package.json packages/contracts/package.json');
    expect(dockerfile).toContain('/app/packages/contracts/package.json ./packages/contracts/package.json');
    expect(dockerfile).toContain('/app/packages/contracts/src ./packages/contracts/src');
  });

  it('installs the shared UI dependency graph before building the auth shell', () => {
    const dockerfile = readFileSync(join(process.cwd(), 'Dockerfile.platform'), 'utf8');
    const uiPackage = JSON.parse(readFileSync(join(process.cwd(), 'packages/ui/package.json'), 'utf8'));
    expect(uiPackage.dependencies['@noble/hashes']).toBe('2.3.0');
    const manifestCopy = dockerfile.indexOf('COPY packages/ui/package.json packages/ui/package.json');
    expect(manifestCopy).toBeGreaterThanOrEqual(0);
    expect(manifestCopy).toBeLessThan(dockerfile.indexOf('RUN pnpm install'));
    expect(dockerfile).toContain('/app/packages/ui/package.json ./packages/ui/package.json');
  });

  it('exits nonzero when the auth shell never becomes ready', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/start-platform-cloud-run.sh'), 'utf8');

    expect(script).toContain('Auth shell did not become ready');
    expect(script).toContain('exit 1');
    expect(script).toContain('kill -0 "$auth_shell_pid"');
  });

  it('stops the sibling process when either child exits unexpectedly', () => {
    const root = process.cwd();
    const script = readFileSync(join(root, 'scripts/start-platform-cloud-run.sh'), 'utf8');

    expect(script).toContain('Platform server exited unexpectedly');
    expect(script).toContain('Auth shell exited unexpectedly');
    expect(script).toContain('shutdown');
    expect(script).toContain("trap 'shutdown; exit 143' INT TERM");
  });
});
