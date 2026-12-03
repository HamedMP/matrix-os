import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const UNIT = "distro/customer-vps/systemd/matrix-guardian.service";
const WRAPPER = "distro/customer-vps/host-bin/matrix-guardian";

function directives(unit: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of unit.split("\n")) {
    const match = /^([A-Za-z]+)=(.*)$/.exec(line.trim());
    if (!match) continue;
    out.set(match[1]!, [...(out.get(match[1]!) ?? []), match[2]!]);
  }
  return out;
}

describe("matrix-guardian systemd unit", () => {
  it("runs unprivileged with the resource limits and hardening from the spec", async () => {
    const unit = directives(await readFile(UNIT, "utf8"));
    expect(unit.get("User")).toEqual(["matrix"]);
    expect(unit.get("Group")).toEqual(["matrix"]);
    expect(unit.get("MemoryMax")).toEqual(["96M"]);
    expect(unit.get("CPUQuota")).toEqual(["5%"]);
    expect(unit.get("Restart")).toEqual(["on-failure"]);
    expect(unit.get("RestartSec")).toEqual(["30"]);
    expect(unit.get("Nice")).toEqual(["10"]);
    expect(unit.get("NoNewPrivileges")).toEqual(["yes"]);
    expect(unit.get("ProtectSystem")).toEqual(["strict"]);
    expect(unit.get("PrivateTmp")).toEqual(["yes"]);
    expect(unit.get("SupplementaryGroups")).toEqual(["systemd-journal"]);
    // The guardian directory is the only writable owner path.
    // "-": a missing directory must not fail namespace setup.
    expect(unit.get("ReadWritePaths")).toEqual(["-/home/matrix/home/system/guardian"]);
    // A persistent startup failure stops restarting.
    expect(unit.get("StartLimitIntervalSec")).toEqual(["600"]);
    expect(unit.get("StartLimitBurst")).toEqual(["5"]);
    expect(unit.get("ExecStart")).toEqual(["/opt/matrix/bin/matrix-guardian"]);
    expect(unit.get("EnvironmentFile")).toEqual(["/opt/matrix/env/host.env"]);
    // The directory is created as matrix, never as root, so a planted symlink cannot redirect a root chown/chmod.
    expect(unit.get("ExecStartPre")).toEqual([
      "+/usr/bin/setpriv --reuid=matrix --regid=matrix --init-groups /usr/bin/install -d -m 0750 /home/matrix/home/system/guardian",
    ]);
    const text = await readFile(UNIT, "utf8");
    expect(text).not.toMatch(/install -d[^\n]*-o matrix/);
    expect(text.indexOf("StartLimitBurst")).toBeLessThan(text.indexOf("[Service]"));
    expect(unit.get("ConditionPathIsDirectory")).toEqual(["/home/matrix/home/system"]);
    expect(unit.get("WantedBy")).toEqual(["multi-user.target"]);
  });

  it("watches exactly the service units that exist in the host bundle", async () => {
    const source = await readFile("packages/gateway/src/guardian/watcher/journal.ts", "utf8");
    for (const name of ["matrix-gateway", "matrix-shell", "matrix-sync-agent", "matrix-code"]) {
      await expect(stat(`distro/customer-vps/systemd/${name}.service`)).resolves.toBeTruthy();
      expect(source).toContain(`"${name}"`);
    }
  });
});

describe("matrix-guardian wrapper", () => {
  it("is an executable bash wrapper that execs the bundled node on the built watcher entry", async () => {
    const wrapper = await readFile(WRAPPER, "utf8");
    expect((await stat(WRAPPER)).mode & 0o111).not.toBe(0);
    expect(wrapper.startsWith("#!/usr/bin/env bash\n")).toBe(true);
    expect(wrapper).toContain('NODE_BIN="${MATRIX_NODE_BIN:-/opt/matrix/runtime/node/bin/node}"');
    expect(wrapper).toContain('APP_DIR="${MATRIX_APP_DIR:-/opt/matrix/app}"');
    expect(wrapper).toMatch(/exec "\$NODE_BIN" [^\n]*"\$APP_DIR\/packages\/gateway\/dist\/guardian\/watcher\/main\.js"\n/);
    // The tsx loader alone exceeds MemoryMax=96M; the watcher relies on Node's native type stripping.
    expect(wrapper).not.toMatch(/^exec[^\n]*tsx/m);
    await execFileAsync("bash", ["-n", WRAPPER]);
  });

  it("references paths the host bundle actually stages", async () => {
    const build = await readFile("scripts/build-host-bundle.sh", "utf8");
    const tsconfig = JSON.parse(await readFile("packages/gateway/tsconfig.json", "utf8")) as { compilerOptions: { outDir: string; rootDir: string } };
    // tsc maps src/guardian/watcher/main.ts to dist/guardian/watcher/main.js.
    expect(tsconfig.compilerOptions).toMatchObject({ outDir: "dist", rootDir: "src" });
    await expect(stat("packages/gateway/src/guardian/watcher/main.ts")).resolves.toBeTruthy();
    expect(build).toContain('test -f "$ROOT_DIR/packages/gateway/dist/guardian/watcher/main.js"');
    // Host-bin is staged into bin/ (installed at /opt/matrix/bin) and units into systemd/.
    expect(build).toContain('cp -a "$ROOT_DIR/distro/customer-vps/host-bin/." "$STAGE_DIR/bin/"');
    expect(build).toContain('cp -a "$ROOT_DIR/distro/customer-vps/systemd/." "$STAGE_DIR/systemd/"');
    expect(build).toContain('"$STAGE_DIR/bin/matrix-guardian"');
    expect(build).toContain('"$STAGE_DIR/runtime/node/bin/node"');
    expect(build).toContain("await import('./packages/gateway/dist/guardian/watcher/watcher.js')");
    const syncAgent = await readFile("distro/customer-vps/host-bin/matrix-sync-agent", "utf8");
    expect(syncAgent).toContain('readonly BIN_DIR="/opt/matrix/bin"');
  });
});

function shellFunction(script: string, name: string): string {
  const start = script.indexOf(`${name}() {`);
  expect(start).toBeGreaterThan(-1);
  return script.slice(start, script.indexOf("\n}\n", start) + 3);
}

async function bash(program: string): Promise<string> {
  return (await execFileAsync("bash", ["-c", program])).stdout.trim();
}

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "guardian-distro-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("matrix-sync-agent guardian enablement", () => {
  it("reconciles the guardian at agent startup and restarts it after installing units", async () => {
    const script = await readFile("distro/customer-vps/host-bin/matrix-sync-agent", "utf8");
    const install = script.indexOf('if [ -f "$extract_dir/systemd/matrix-guardian.service" ]; then\n      # Restart so a running watcher picks up the new release.\n      reconcile_guardian_service restart\n    fi\n');
    expect(install).toBeGreaterThan(script.indexOf('sudo systemctl start --no-block matrix-developer-tools.service || true'));
    expect(install).toBeGreaterThan(script.indexOf("Installed systemd units"));
    const startupCall = script.indexOf('\nreconcile_guardian_service start || log "WARN');
    expect(startupCall).toBeGreaterThan(script.indexOf("\nrecover_interrupted_update\n"));
    expect(startupCall).toBeLessThan(script.indexOf("\nwhile true; do\n"));
  });

  async function reconcile(options: { unit: boolean; window: string | null; fail?: string; verb: string }) {
    const script = await readFile("distro/customer-vps/host-bin/matrix-sync-agent", "utf8");
    const functions = `${shellFunction(script, "guardian_window_over")}${shellFunction(script, "reconcile_guardian_service")}`;
    return withTempDir(async (dir) => {
      if (options.unit) await writeFile(join(dir, "matrix-guardian.service"), "[Unit]\n");
      if (options.window) await writeFile(join(dir, "window.json"), options.window);
      const program = [
        "set -euo pipefail",
        `log() { echo "log: $*"; }`,
        `sudo() { echo "sudo: $*"; if [ "$2" = "${options.fail ?? "none"}" ]; then return 1; fi; }`,
        `GUARDIAN_WINDOW_FILE=${dir}/window.json`,
        `GUARDIAN_UNIT_FILE=${dir}/matrix-guardian.service`,
        functions,
        `reconcile_guardian_service ${options.verb}`,
        "echo status=$?",
      ].join("\n");
      return bash(program);
    });
  }

  it("enables and starts the guardian inside the window", async () => {
    const out = await reconcile({ unit: true, window: '{"endsAt":"2999-01-01T00:00:00.000Z"}', verb: "restart" });
    expect(out).toContain("sudo: systemctl enable matrix-guardian.service");
    expect(out).toContain("sudo: systemctl restart --no-block matrix-guardian.service");
    expect(out).not.toContain("disable");
    expect(out).toContain("status=0");
    const noWindowYet = await reconcile({ unit: true, window: null, verb: "start" });
    expect(noWindowYet).toContain("sudo: systemctl start --no-block matrix-guardian.service");
  });

  it("disables the guardian once window.json says the window is over", async () => {
    const out = await reconcile({ unit: true, window: '{"endsAt":"2020-01-01T00:00:00.000Z"}', verb: "restart" });
    expect(out).toContain("sudo: systemctl disable --now matrix-guardian.service");
    expect(out).not.toContain("systemctl enable");
    expect(out).toContain("status=0");
  });

  it("does nothing without the unit and never fails the caller when systemctl fails", async () => {
    expect(await reconcile({ unit: false, window: null, verb: "start" })).toBe("status=0");
    for (const fail of ["enable", "start", "disable"]) {
      const window = fail === "disable" ? '{"endsAt":"2020-01-01T00:00:00.000Z"}' : null;
      const out = await reconcile({ unit: true, window, fail, verb: "start" });
      expect(out).toContain("log: WARN: failed to");
      expect(out).toContain("status=0");
    }
  });

  it("guardian_window_over reads only endsAt and treats unreadable files as not over", async () => {
    const script = await readFile("distro/customer-vps/host-bin/matrix-sync-agent", "utf8");
    const fn = shellFunction(script, "guardian_window_over");
    const now = String(Date.parse("2026-12-04T10:00:00Z") / 1000);
    const run = (content: string | null) => withTempDir(async (dir) => {
      if (content !== null) await writeFile(join(dir, "window.json"), content);
      return bash(`${fn}\nGUARDIAN_WINDOW_FILE=${dir}/window.json\nif guardian_window_over ${now}; then echo over; else echo active; fi`);
    });
    expect(await run('{"endsAt":"2026-12-01T00:00:00.000Z"}')).toBe("over");
    expect(await run('{"endsAt":"2026-12-04T10:00:00.000Z"}')).toBe("over");
    expect(await run('{"endsAt":"2026-12-18T00:00:00.000Z"}')).toBe("active");
    expect(await run(null)).toBe("active");
    expect(await run("not json")).toBe("active");
    expect(await run('{"endsAt":"$(id)"}')).toBe("active");
  });
});
