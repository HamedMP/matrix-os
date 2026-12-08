// Fresh hosts get every bundled terminal user unit (spec 2772 A1): the
// self-host installer and golden-snapshot activation each run their real
// install step against a scratch /etc/systemd/user, and herdr-core's unit must
// land there next to the Zellij unit and the terminal slice. Updates install
// the whole directory already (matrix-sync-agent), so only these two paths copy
// a list that can drift.
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const ROOT = process.cwd();
const BUNDLED_UNITS = join(ROOT, "distro/customer-vps/systemd-user");
const scratch: string[] = [];
afterEach(async () => { await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

/** Stubs only what touches the machine; `install` really copies into the scratch target. */
const STUBS = [
  "install() {",
  "  local args=() dir=0",
  "  while [ $# -gt 0 ]; do",
  "    case \"$1\" in -o|-g|-m) shift 2 ;; -d) dir=1; shift ;; *) args+=(\"$1\"); shift ;; esac",
  "  done",
  "  if [ \"$dir\" = 1 ]; then mkdir -p \"${args[@]}\"; else cp \"${args[0]}\" \"${args[1]}\"; fi",
  "}",
  "id() { echo 1000; }",
  "run_required() { :; }",
  "write_run_user_dropins() { :; }",
].join("\n");

async function runSnippet(snippet: string): Promise<string[]> {
  const target = await mkdtemp(join(tmpdir(), "user-units-"));
  scratch.push(target);
  const script = snippet
    .replaceAll("/opt/matrix/user-systemd", BUNDLED_UNITS)
    .replaceAll("/etc/systemd/user", target);
  await run("bash", ["-c", `set -euo pipefail\n${STUBS}\n${script}`], { timeout: 10_000 });
  return (await readdir(target)).sort();
}

async function bundledUnits(): Promise<string[]> {
  return (await readdir(BUNDLED_UNITS)).filter((name) => /\.(service|slice)$/.test(name)).sort();
}

describe("terminal user units on a fresh host", () => {
  it("the self-host installer installs every bundled unit, herdr-core included", async () => {
    const source = await readFile(join(ROOT, "scripts/install-server.sh"), "utf8");
    const fn = /^install_terminal_user_units\(\) \{\n[\s\S]*?\n\}\n/m.exec(source)?.[0];
    expect(fn).toBeDefined();
    const installed = await runSnippet(`MATRIX_RUN_USER=matrix\nMATRIX_HOME_DIR=/home/matrix/home\n${fn}\ninstall_terminal_user_units`);
    expect(installed).toEqual(await bundledUnits());
    expect(installed).toContain("matrix-herdr-core.service");
  });

  // Fault detected (Greptile on #4086): a self-host home such as /home/alice/matrix
  // got no override, so WorkingDirectory=/home/matrix/home kept `hc serve` from starting.
  it("the self-host installer points herdr-core at a custom Matrix home", async () => {
    const target = await mkdtemp(join(tmpdir(), "user-units-"));
    scratch.push(target);
    const installer = join(ROOT, "scripts/install-server.sh");
    const fn = /^write_run_user_dropins\(\) \{\n[\s\S]*?\n\}\n/m.exec(await readFile(installer, "utf8"))![0].replaceAll("/etc/systemd", target);
    const script = `set -euo pipefail\nsource "${installer}"\n${STUBS.replace(/\nwrite_run_user_dropins.*$/, "")}\nchmod() { :; }\n${fn}\n`
      + "MATRIX_RUN_USER=alice MATRIX_RUN_GROUP=alice MATRIX_HOME_DIR=/home/alice/matrix\nwrite_run_user_dropins";
    await run("bash", ["-c", script], { timeout: 10_000, env: { ...process.env, MATRIX_INSTALL_SOURCE_ONLY: "1" } });
    const dropin = await readFile(join(target, "user/matrix-herdr-core.service.d/10-self-host-home.conf"), "utf8");
    const unit = await readFile(join(BUNDLED_UNITS, "matrix-herdr-core.service"), "utf8");
    const homeLines = unit.split("\n").filter((line) => line.includes("/home/matrix/home"));
    expect(homeLines).toContain("WorkingDirectory=/home/matrix/home");
    for (const line of homeLines) expect(dropin.split("\n")).toContain(line.replace("/home/matrix/home", "/home/alice/matrix"));
  });

  it("golden-snapshot activation installs every bundled unit, herdr-core included", async () => {
    const source = await readFile(join(ROOT, "distro/customer-vps/host-bin/matrix-golden-snapshot-activate"), "utf8");
    const loop = /^ {2}for unit in [^\n]*matrix-zellij@\.service[^\n]*; do\n[\s\S]*?\n {2}done\n/m.exec(source)?.[0];
    expect(loop).toBeDefined();
    const installed = await runSnippet(loop!);
    expect(installed).toEqual(await bundledUnits());
    expect(installed).toContain("matrix-herdr-core.service");
  });
});
