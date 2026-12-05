import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Hamed, 2026-12-04: connecting a computer to a Matrix account closes its public
// port. These tests source the real installer (functions only), like the
// account-connection tests in self-host-installer-options.test.ts.
const root = process.cwd();
const script = join(root, "scripts/install-server.sh");

function run(body: string) {
  const result = spawnSync("bash", ["-c", `set -Eeuo pipefail\nsource "$INSTALLER"\n${body}`], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: process.env.HOME ?? "/tmp",
      INSTALLER: script,
      MATRIX_INSTALL_SOURCE_ONLY: "1",
      MATRIX_INSTALL_NONINTERACTIVE: "1",
      MATRIX_INSTALL_COLOR: "never",
      MATRIX_NO_TELEMETRY: "1",
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("connecting closes the public port", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "matrix-connect-public-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  // Records what the install steps were asked to do instead of touching the system.
  function connectRun(connected: boolean) {
    const hostEnv = join(dir, "host.env");
    writeFileSync(hostEnv, "MATRIX_SELF_HOSTED=1\nMATRIX_ACCESS_MODE=public\nSHELL_ORIGIN=http://203.0.113.7\nUPGRADE_TOKEN=owned-token\n");
    const calls = join(dir, "calls");
    const result = run(`d='${dir}'
printf '#!/bin/sh\\necho "setup $*"\\n${connected ? `: >"${dir}/owned-machine.env"\\n` : ""}' >"$d/setup"; chmod 755 "$d/setup"
configure_nginx() { echo "nginx $OPT_ACCESS" >>'${calls}'; }
run_required() { echo "run $1" >>'${calls}'; }
restart_required_service() { echo "restart $1" >>'${calls}'; }
verify_loopback_listeners() { echo "verify-loopback" >>'${calls}'; }
parse_args --connect
MATRIX_HOST_ENV_FILE='${hostEnv}' restore_saved_access_mode >/dev/null
MATRIX_HOST_ENV_FILE='${hostEnv}' MATRIX_INSTALL_LOG=/dev/null MATRIX_CONNECT_SETUP="$d/setup" MATRIX_CONNECT_MACHINE_ENV="$d/owned-machine.env" connect_machine
printf 'access=%s\\n' "$OPT_ACCESS"`);
    let log = "";
    try { log = readFileSync(calls, "utf8"); } catch { log = ""; }
    return { result, hostEnv: readFileSync(hostEnv, "utf8"), log };
  }

  it("switches a connected public install to tunnel-only access and says what changed", () => {
    const { result, hostEnv, log } = connectRun(true);
    expect(result.status, result.stderr).toBe(0);
    expect(hostEnv).toContain("MATRIX_ACCESS_MODE=tunnel\n");
    expect(hostEnv).not.toContain("MATRIX_ACCESS_MODE=public");
    // The connector's keys and every other line stay.
    expect(hostEnv).toContain("UPGRADE_TOKEN=owned-token\n");
    expect(hostEnv).toContain("SHELL_ORIGIN=http://203.0.113.7\n");
    expect(log.split("\n")).toEqual(expect.arrayContaining(["nginx tunnel", "restart matrix-gateway", "verify-loopback"]));
    expect(result.stdout).toContain("access=tunnel");
    expect(result.stdout).toContain("Closed the public port");
    expect(result.stdout).toContain("--access tailscale");
  });

  it("keeps the public port when the computer did not get connected", () => {
    const { result, hostEnv, log } = connectRun(false);
    expect(result.status, result.stderr).toBe(0);
    expect(hostEnv).toContain("MATRIX_ACCESS_MODE=public\n");
    expect(log).toBe("");
    expect(result.stdout + result.stderr).toContain("public port stays open");
  });

  it("renders a tunnel-only site that listens on loopback only and keeps Basic Auth", () => {
    const result = run("render_nginx_site tunnel _ /etc/nginx/matrix-self-host.htpasswd off");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("listen 127.0.0.1:80 default_server;");
    expect(result.stdout).not.toMatch(/listen 80 default_server;|listen unix:/);
    expect(result.stdout).toContain("auth_basic_user_file /etc/nginx/matrix-self-host.htpasswd;");
  });

  it("keeps tunnel-only access on a rerun without asking for a private network", () => {
    const hostEnv = join(dir, "host.env");
    writeFileSync(hostEnv, "MATRIX_SELF_HOSTED=1\nMATRIX_ACCESS_MODE=tunnel\n");
    const result = run(`install_tailscale() { echo "tailscale-installed"; }
parse_args
MATRIX_HOST_ENV_FILE='${hostEnv}' restore_saved_access_mode >/dev/null
configure_private_network
printf 'access=%s\\n' "$OPT_ACCESS"`);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split("\n").at(-1)).toBe("access=tunnel");
    expect(result.stdout).not.toContain("tailscale-installed");
  });
});
