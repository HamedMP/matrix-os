import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

describe('customer VPS production runtime loader', () => {
  it('loads the compiled gateway with the package-aware production launcher', () => {
    const root = process.cwd();
    const buildScript = readFileSync(join(root, 'scripts/build-host-bundle.sh'), 'utf8');
    const launcher = readFileSync(join(root, 'distro/customer-vps/host-bin/matrix-gateway'), 'utf8');
    const smokePath = join(root, 'scripts/smoke-gateway-production-loader.mjs');
    const smoke = readFileSync(smokePath, 'utf8');

    expect(launcher).toContain(
      '"$NODE_BIN" --import=tsx "$APP_DIR/packages/gateway/dist/main.js" &',
    );
    expect(buildScript).toContain(
      'node --import=tsx "$ROOT_DIR/scripts/smoke-gateway-production-loader.mjs"',
    );
    expect(smoke).toContain('await import("../packages/gateway/dist/server.js")');
    expect(smoke).toContain('await import("@matrix-os/terminal-runtime")');
    expect(smoke).toContain(
      'await import("@matrix-os/terminal-runtime/user-systemd-capacity")',
    );

    // A busy runner can spend more than two minutes compiling this workspace.
    // execFileSync also throws if a timed-out child handles SIGTERM and exits 0.
    execFileSync(
      'pnpm',
      ['--filter', '@matrix-os/gateway', 'build'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 240_000,
      },
    );

    const sourceAppRuntime = join(root, 'packages/gateway/src/app-runtime');
    const builtAppRuntime = join(root, 'packages/gateway/dist/app-runtime');
    mkdirSync(builtAppRuntime, { recursive: true });
    for (const name of readdirSync(sourceAppRuntime).filter((entry) => entry.endsWith('.html'))) {
      copyFileSync(join(sourceAppRuntime, name), join(builtAppRuntime, name));
    }

    const output = execFileSync(process.execPath, ['--import=tsx', smokePath], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(output).toContain('Gateway production workspace imports resolved');
  }, 280_000);
});
