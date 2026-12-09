import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = join(process.cwd(), "scripts/install.sh");
const code = "K7M4-P9Q2";
const pair = ["--join", "--pair", code];
let dir: string;

function run(args: string[], policy = '{"state":"none"}', fail = "") {
  writeFileSync(join(dir, "calls"), "");
  const result = spawnSync("sh", [script, ...args], {
    cwd: dir, encoding: "utf8", timeout: 5000,
    env: { HOME: dir, PATH: dir + ":/usr/bin:/bin", POLICY: policy, FAIL: fail, LOG: join(dir, "calls"), MATRIX_VERSION: "fixture" },
  });
  return { ...result, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean) };
}

describe("compute node join through the public installer", () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "matrix-join-"));
    writeFileSync(join(dir, "matrix-node"), [
      "#!/bin/sh", 'echo "$*" >> "$LOG"', '[ "$1" != "$FAIL" ] || exit 17',
      '[ "$1" != device-policy ] || echo "$POLICY"',
    ].join("\n"), { mode: 0o755 });
    for (const name of ["curl", "wget", "sudo"]) {
      writeFileSync(join(dir, name), '#!/bin/sh\necho unexpected-external-call >> "$LOG"\nexit 91\n', { mode: 0o755 });
    }
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("previews a managed join without a pairing code, terminal or approval", () => {
    const result = run(["--join", "--dry-run", "--matrix-network", "--keep-awake-ac"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual(["device-policy --json"]);
    expect(result.stdout).toMatch(/pair.*managed Matrix network/i);
    expect(result.stdout).toContain("keep awake on AC");
    expect(result.stdout).toContain("user service");
    expect(result.stdout).toContain("tailscale on");
  });

  it("checks the selected transport and keeps the pairing code out of the preview", () => {
    const policy = '{"state":"enforced","policy":{"allowPairing":true,"allowRemoteAccess":true,"allowTailscale":false}}';
    const refused = run([...pair, "--dry-run", "--matrix-network"], policy);
    expect(refused.status).not.toBe(0);
    expect(refused.calls).toEqual(["device-policy --json"]);
    const allowed = run([...pair, "--tailscale", "--dry-run"], policy);
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(allowed.calls).toEqual(["device-policy --json"]);
    expect(allowed.stdout).toContain("existing Tailscale");
    expect(allowed.stdout + allowed.stderr).not.toContain(code);
    expect(allowed.stdout).not.toContain("tailscale on");
  });

  it("uses the installed node and enables the Matrix network only on explicit approval", () => {
    const result = run([...pair, "--matrix-network", "--yes", "--keep-awake-ac"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual(["device-policy --json", "pair --pair " + code + " --matrix-network", "power --keep-awake-ac on", "install", "tailscale on --yes"]);
  });

  it.each([["SSH", [], ""], ["existing Tailscale", ["--tailscale"], " --tailscale"]] as const)(
    "pairs over %s without enrolling in a new network", (_name, flags, suffix) => {
      const result = run([...pair, ...flags]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.calls).toEqual(["device-policy --json", "pair --pair " + code + suffix, "install"]);
    },
  );

  it.each(['{"state":"invalid"}', '{"state":"enforced","policy":{"allowPairing":false,"allowRemoteAccess":true,"allowTailscale":true}}', '{}', 'invalid'])(
    "refuses pairing for an invalid or denying device policy", (policy) => {
      const result = run(pair, policy);
      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual(["device-policy --json"]);
    },
  );

  it("stops a headless network join without approval before pairing", () => {
    const result = run([...pair, "--matrix-network"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--yes");
    expect(result.calls.some((line) => /^(pair|install|tailscale)/.test(line))).toBe(false);
  });

  it("applies the managed Tailscale policy only when starting the node's own network", () => {
    const policy = '{"state":"enforced","policy":{"allowPairing":true,"allowRemoteAccess":true,"allowTailscale":false}}';
    const managed = run([...pair, "--matrix-network", "--yes"], policy);
    expect(managed.status).not.toBe(0);
    expect(managed.calls).toEqual(["device-policy --json"]);
    const existing = run([...pair, "--tailscale"], policy);
    expect(existing.status, existing.stderr).toBe(0);
    expect(existing.calls).toEqual(["device-policy --json", "pair --pair " + code + " --tailscale", "install"]);
  });

  it("reports a missing node before any CLI download", () => {
    // Restrict PATH to the fixture so a developer's installed node cannot run.
    rmSync(join(dir, "matrix-node"));
    const result = spawnSync("/bin/sh", [script, ...pair], {
      encoding: "utf8", env: { HOME: dir, PATH: dir, LOG: join(dir, "calls") },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("matrix-node installation is required");
  });

  it("does not install or join after a pairing failure", () => {
    const result = run([...pair, "--matrix-network", "--yes"], '{"state":"none"}', "pair");
    expect(result.status).toBe(17);
    expect(result.calls).toEqual(["device-policy --json", "pair --pair " + code + " --matrix-network"]);
  });
});
