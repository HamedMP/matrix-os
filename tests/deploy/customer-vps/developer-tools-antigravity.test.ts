import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Antigravity has no npm package: provisioning must use Google's installer, place
// `agy` in the managed prefix, and track it like the other optional tools.
const developerTools = readFileSync("distro/customer-vps/host-bin/matrix-install-developer-tools", "utf8");
const toolPack = readFileSync("distro/customer-vps/host-bin/matrix-install-tool-pack", "utf8");
const temporary: string[] = [];
afterEach(() => { for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true }); });

function functionSource(source: string, name: string): string {
  const definition = source.match(new RegExp(`\\n${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))?.[0];
  if (!definition) throw new Error(`Missing function ${name}`);
  return definition;
}

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "matrix-antigravity-install-"));
  temporary.push(directory);
  return directory;
}

describe("Antigravity optional developer tool provisioning", () => {
  it("maps the antigravity tool id to the agy executable and requires both marker and executable", () => {
    const prefix = scratch();
    mkdirSync(join(prefix, "bin"));
    const run = (body: string) => spawnSync("bash", ["-c", [
      'NODE_PREFIX="$1"', 'INSTALLED_FILE="$1/installed-tools"',
      functionSource(developerTools, "tool_bin_name"), functionSource(developerTools, "is_tool_installed"), body,
    ].join("\n"), "bash", prefix], { encoding: "utf8", timeout: 5_000 });

    expect(run("tool_bin_name antigravity").stdout).toBe("agy\n");
    writeFileSync(join(prefix, "installed-tools"), "antigravity\n");
    expect(run("is_tool_installed antigravity").status).toBe(1);
    writeFileSync(join(prefix, "bin/agy"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    expect(run("is_tool_installed antigravity").status).toBe(0);
    writeFileSync(join(prefix, "installed-tools"), "");
    expect(run("is_tool_installed antigravity").status).toBe(1);
  });

  it("accepts antigravity in the provisioning loop and keeps it out of the default tool list", () => {
    expect(developerTools).toMatch(/^\s+codex\|claude-code\|opencode\|pi\|antigravity\) ;;$/m);
    expect(developerTools).toContain('TOOLS="${MATRIX_DEVELOPER_TOOLS-codex claude-code opencode pi}"');
  });

  it("downloads Google's installer with timeouts and runs it as the owner into the managed prefix", () => {
    const directory = scratch();
    const calls = join(directory, "calls");
    const install = functionSource(toolPack, "install_antigravity_package");
    const result = spawnSync("bash", ["-c", [
      "set -euo pipefail",
      `CALLS=${JSON.stringify(calls)}`,
      'NODE_PREFIX=/synthetic/node',
      toolPack.match(/^ANTIGRAVITY_INSTALLER_URL=.*$/m)?.[0] ?? "exit 90",
      'log() { :; }',
      'retry() { shift 2; "$@"; }',
      'curl() { printf "curl %s\\n" "$*" >>"$CALLS"; while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then printf "#!/bin/bash\\necho fixture-installer\\n" >"$2"; fi; shift; done; }',
      // The owner cannot enter root's 0700 mktemp directory: the script must arrive on stdin, not by path.
      'run_as_matrix() { printf "as-matrix %s\\n" "$*" >>"$CALLS"; printf "stdin %s\\n" "$(tail -n 1)" >>"$CALLS"; }',
      install,
      "install_antigravity_package",
    ].join("\n")], { encoding: "utf8", timeout: 5_000 });

    expect(result.status, result.stderr).toBe(0);
    const lines = readFileSync(calls, "utf8").trim().split("\n");
    expect(lines[0]).toMatch(/^curl --fail --location .*--connect-timeout 10 --max-time 120 https:\/\/antigravity\.google\/cli\/install\.sh -o /);
    expect(lines[1]).toBe("as-matrix bash -s -- --dir /synthetic/node/bin");
    expect(lines[2]).toBe("stdin echo fixture-installer");
    expect(lines).toHaveLength(3);
  });

  it("dispatches the antigravity pack and documents it in usage", () => {
    expect(toolPack).toContain("  antigravity) with_pack_lock \"$pack\" install_antigravity ;;");
    expect(toolPack).toMatch(/Usage: matrix-install-tool-pack <[^>]*\|antigravity\|/);
  });
});
