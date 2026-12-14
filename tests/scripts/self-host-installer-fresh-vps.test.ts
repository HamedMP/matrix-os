import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// ENG-712: the documented `curl ... | sudo bash` on a fresh root-only VPS
// (Hetzner, DigitalOcean). These tests source the real installer (functions
// only) and assert what that first run decides and prints.
const root = process.cwd();
const script = join(root, "scripts/install-server.sh");

function run(body: string, env: Record<string, string> = {}) {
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
      ...env,
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("self-host installer on a fresh root-only VPS", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "matrix-installer-fresh-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("run user", () => {
    // getent exits 2 for an account that does not exist yet.
    const freshMachine = `getent() { return 2; }\n`;
    const show = `printf 'user=%s|%s\\n' "$MATRIX_RUN_USER" "$MATRIX_HOME_DIR"`;

    it.each([
      ["root running sudo", { SUDO_USER: "root" }],
      ["a root login without sudo", {}],
    ])("uses the matrix account for %s with no terminal, and says how to choose another", (_name, env) => {
      const result = run(`${freshMachine}parse_args\nresolve_run_user\n${show}`, {
        ...env,
        MATRIX_EXISTING_HOST_ENV: join(dir, "missing.env"),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("user=matrix|/home/matrix/home");
      expect(result.stdout).toMatch(/Running Matrix as the account 'matrix'.*--user <name>/);
    });

    it("still refuses an explicit --user root", () => {
      const result = run(`${freshMachine}parse_args --user root\nresolve_run_user`, {
        SUDO_USER: "root",
        MATRIX_EXISTING_HOST_ENV: join(dir, "missing.env"),
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Matrix must not run as root");
    });

    it("uses the sudo account without a notice when a person ran sudo", () => {
      const result = run(`${freshMachine}parse_args\nresolve_run_user\n${show}`, {
        SUDO_USER: "alice",
        MATRIX_EXISTING_HOST_ENV: join(dir, "missing.env"),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("user=alice|/home/alice/matrix");
      expect(result.stdout).not.toContain("Running Matrix as the account");
    });

    it("keeps the account of an existing install when root reruns it", () => {
      const existing = join(dir, "host.env");
      writeFileSync(existing, "MATRIX_RUNTIME_USER=alice\nMATRIX_HOME=/home/alice/matrix\n");
      const result = run(`${freshMachine}parse_args\nresolve_run_user\n${show}`, {
        SUDO_USER: "root",
        MATRIX_EXISTING_HOST_ENV: existing,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("user=alice|/home/alice/matrix");
      expect(result.stdout).not.toContain("Running Matrix as the account");
    });
  });

  describe("summary before the private-network sign-in", () => {
    function summary(vars: string, env: Record<string, string> = {}) {
      return run(
        `hostname() { printf '203.0.113.7\\n'; }
MATRIX_RUN_USER=alice MATRIX_HOME_DIR=/home/alice/matrix OPT_BROWSER=on OPT_HERDR=off
${vars}
print_summary`,
        env,
      );
    }

    it("says Matrix is not reachable yet and prints the next commands, with no broken URLs", () => {
      const result = summary("OPT_ACCESS=tailscale MATRIX_TAILNET_URL=");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("Matrix OS is installed, but you cannot open it yet");
      expect(result.stdout).toContain("\n  sudo tailscale up\n");
      expect(result.stdout).toContain("\n  curl -fsSL https://matrix-os.com/install-server.sh | sudo bash\n");
      expect(result.stdout).not.toContain("(finish");
      expect(result.stdout).not.toContain("/code/");
      expect(result.stdout).not.toContain("/cli");
      expect(result.stdout).not.toContain("install complete");
    });

    it("gives a connected install its Matrix account link instead of a private-network step", () => {
      const result = summary("OPT_ACCESS=tunnel MATRIX_TAILNET_URL= MATRIX_PLATFORM_URL=https://app.matrix-os.com");
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("Matrix OS standalone install complete");
      expect(result.stdout).toContain("Open: https://app.matrix-os.com");
      expect(result.stdout).toContain("Sign-in: your Matrix account");
      expect(result.stdout).not.toContain("cannot open it yet");
      expect(result.stdout).not.toContain("tailscale up");
    });

    it("gives the Headscale login server and keeps opt-outs in the rerun command", () => {
      const result = summary(
        "OPT_ACCESS=headscale OPT_LOGIN_SERVER=https://hs.example.com MATRIX_TAILNET_URL= OPT_BROWSER=off OPT_HERDR=off MATRIX_HERDR_CORE_BIN=/usr/local/bin/herdr-core",
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("\n  sudo tailscale up --login-server=https://hs.example.com\n");
      expect(result.stdout).toContain(
        "\n  curl -fsSL https://matrix-os.com/install-server.sh | sudo bash -s -- --no-browser --no-herdr\n",
      );
    });

    it("keeps a chosen release channel and bundle in the rerun command", () => {
      const result = summary("OPT_ACCESS=tailscale MATRIX_TAILNET_URL=", {
        MATRIX_CHANNEL: "stable",
        MATRIX_HOST_BUNDLE_URL: "https://bundles.example.com/pr-1/matrix-host-bundle.tar.gz",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(
        "\n  curl -fsSL https://matrix-os.com/install-server.sh | sudo MATRIX_CHANNEL=stable MATRIX_HOST_BUNDLE_URL=https://bundles.example.com/pr-1/matrix-host-bundle.tar.gz bash\n",
      );
    });

    it("prints the address, code editor and CLI gateway once signed in", () => {
      const result = summary(
        "OPT_ACCESS=tailscale MATRIX_TAILNET_URL=https://box.example.ts.net MATRIX_TAILSCALE_OWNER_LOGIN=alice@example.com",
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("Open: https://box.example.ts.net\n");
      expect(result.stdout).toContain("Code editor: https://box.example.ts.net/code/\n");
      expect(result.stdout).toContain("CLI gateway: https://box.example.ts.net/cli\n");
      expect(result.stdout).not.toContain("cannot open it yet");
    });
  });

  describe("browser use health check", () => {
    // First live run: the desktop panel exits once while the display starts and
    // systemd restarts it 3s later; a single check in that window reported
    // "systemctl exit 3" and browser use as failed.
    function check(failures: number, secondsPerCheck = 0) {
      const calls = join(dir, "calls");
      const result = run(
        `timeout() { printf '%s\\n' "$*" >>"${calls}"; SECONDS=$((SECONDS + ${secondsPerCheck})); [ "$(wc -l <"${calls}")" -gt ${failures} ]; }
sleep() { :; }
MATRIX_INSTALL_LOG=/dev/null
browser_health_ok`,
      );
      const lines = readFileSync(calls, "utf8").trim().split("\n");
      return { result, lines };
    }

    it("passes once a unit that was restarting is back", () => {
      const { result, lines } = check(2);
      expect(result.status, result.stderr).toBe(0);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe("60 /opt/matrix/bin/matrix-install-browser --health-check");
    });

    it("gives up after a bounded number of checks", () => {
      const { result, lines } = check(1000);
      expect(result.status).not.toBe(0);
      expect(lines).toHaveLength(10);
    });

    it("keeps every check inside one 60-second deadline", () => {
      const { result, lines } = check(1000, 25);
      expect(result.status).not.toBe(0);
      expect(lines.map((line) => line.split(" ")[0])).toEqual(["60", "35", "10"]);
    });

    it("is what configure_browser uses after setup", () => {
      const body = readFileSync(script, "utf8").split("\nconfigure_browser() {")[1]!.split("\n}\n")[0]!;
      expect(body).toContain("&& browser_health_ok; then");
      expect(body).not.toContain("--health-check");
    });
  });
});

