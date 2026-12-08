import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { TerminalEngineMigration } from "../../../packages/terminal-runtime/src/engine-migration.js";
import { createEngineMigrationControl } from "../../../packages/terminal-runtime/src/engine-migration-service.js";
import { createEngineStatusReporter } from "../../../packages/terminal-runtime/src/engine-status.js";
import { HerdrCoreRuntimeAdapter } from "../../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { ensureHerdrCore } from "../../../packages/terminal-runtime/src/herdr-core-service.js";
import { TerminalRuntime } from "../../../packages/terminal-runtime/src/runtime.js";
import { TerminalRuntimeSocketServer } from "../../../packages/terminal-runtime/src/socket-server.js";
import { TerminalWorkspaceStore } from "../../../packages/terminal-runtime/src/workspace-store.js";
import { ZellijCliRuntimeAdapter } from "../../../packages/terminal-runtime/src/zellij-adapter.js";
import { syncAgentHarnessSource } from "./helpers/sync-agent-source.js";
import { stageTerminalTargetGeneration } from "./helpers/terminal-target-generation.js";
import { prepareMixedWorkspace } from "./helpers/mixed-terminal-install.js";

const exec = promisify(execFile);
const hostBin = resolve("distro/customer-vps/host-bin");
const installed = "v2026.12.08-2";
const older = "v2026.12.08-1";
if (process.env.MATRIX_REQUIRE_REAL_HC === "1" && !process.env.MATRIX_TEST_ZELLIJ_BIN) {
  throw new Error("Host downgrade qualification requires the pinned Zellij binary");
}

// Keep the updater, manifest marker, archive verification, rollback CLI and runtime
// socket real. Replace platform downloads and privileged service control at the host boundary.
const host = `
sudo() {
  if [ "$*" = "rm -f $ROLLBACK_TRIGGER" ]; then rm -f -- "$ROLLBACK_TRIGGER"; return; fi
  if [ "$*" = "rm -f -- $UPDATE_TRIGGER" ]; then rm -f -- "$UPDATE_TRIGGER"; return; fi
  if [ "$*" = "rm -rf -- $UPDATE_TRANSACTION_DIR" ]; then rm -rf -- "$UPDATE_TRANSACTION_DIR"; return; fi
  if [ "$*" = "rm -rf $APP_DIR.rollback" ]; then rm -rf -- "$APP_DIR.rollback"; return; fi
  if [ "$*" = "tee $VERSION_FILE" ]; then tee "$VERSION_FILE"; return; fi
  if [ "$1 $2" = "mv -Tf" ] && [[ "$3" = "$TEST_ROOT/"* && "$4" = "$TEST_ROOT/"* ]]; then mv -Tf "$3" "$4"; return; fi
  if [ "$1" = cp ] && [ "$2 $3" = "-a --" ] && [[ "$4" = "$TEST_ROOT/"* && "$5" = "$TEST_ROOT/"* ]]; then cp -a -- "$4" "$5"; return; fi
  if [ "$1 $2" = "rm -f" ] && [ "$3" = -- ] && [[ "$4" = "$TEST_ROOT/"* ]]; then rm -f -- "$4"; return; fi
  if [ "$1" = install ] && [[ "$8" = "$TEST_ROOT/"* && "$9" = "$TEST_ROOT/"* ]]; then cp "$8" "$9"; return; fi
  if [ "$1" = "-u" ] && [ "$2" = "matrix" ]; then shift 2; "$@"; return; fi
  if [ "$*" = "systemctl is-active --quiet matrix-terminal-runtime.service" ]; then return 0; fi
  if [ "$1" = mv ] && [[ "$2" = "$TEST_ROOT/"* && "$3" = "$TEST_ROOT/"* ]]; then shift; mv "$@"; return; fi
  if [ "$*" = "systemctl start matrix-terminal-runtime" ]; then
    printf 'export MATRIX_TERMINAL_RUNTIME_SOCKET=%q\n' "$TEST_ROOT/restored.sock" >"$TEST_ROOT/env/host.env"
    return
  fi
  if [ "$1" = systemctl ] && [ "$2" = start ]; then return 0; fi
  if [ "$*" = "systemctl daemon-reload" ]; then return 0; fi
  case "$1" in
    /usr/bin/test) return 1 ;;
    mkdir) shift; mkdir "$@" ;;
    chown) return 0 ;;
    *) echo "Unexpected sudo: $*" >&2; return 1 ;;
  esac
}
stop_runtime_services() { echo SERVICE_STOP; [ "$TEST_FORMAT" = admitted ]; }
ensure_update_headroom() { :; }
update_request_identity() { echo fixture; }
load_trusted_apply_manifest() { cat "$UPDATE_MARKER"; }
download_bundle() { cp "$TEST_ROOT/archive.tgz" "$5"; }
prepare_legacy_r2_migration() { :; }
record_nginx_https_baseline() { :; }
record_update_payload_directory() { :; }
record_legacy_symphony_unit() { :; }
record_update_file() { :; }
seal_update_transaction_permissions() { :; } # production chowns the transaction as root
finish_unmutated_update_transaction() { :; }
resume_unmutated_update_transaction() { :; }
cleanup_staged_update_artifacts() { :; }
install_terminal_runtime_bootstrap_helpers() { :; }
install_terminal_runtime_payload() { :; }
running_gateway_version() { cat "$VERSION_FILE"; }
retire_legacy_symphony() { :; }
mark_hermes_reconciliation_pending() { :; }
reconcile_hermes_release() { :; }
remove_legacy_r2_credentials() { :; }
retire_completed_same_version_repair() { :; }
clean_staging() { :; }
restart_sync_agent_after_update() { :; }
activate_terminal_runtime_generation() { :; }
reload_terminal_user_manager() { :; }
cleanup_terminal_runtime_generations() { :; }
resume_symphony_after_update() { :; }
curl() { return 0; } # local gateway probe
`;

it.for([
  ["explicit", "current"], ["recovery", "current"], ["health", "current"],
  ["explicit", "markerless"], ["recovery", "markerless"], ["health", "markerless"],
  ["explicit", "pre-generation"], ["recovery", "pre-generation"], ["explicit", "admitted"], ["recovery", "admitted"],
  ["recovery", "failed-startup"],
  ["health", "verified"], ["health", "stale-holder"],
  ["explicit", "late-refusal"], ["recovery", "late-refusal"],
  ["explicit", "bad-payload"], ["recovery", "bad-payload"],
  ["explicit", "waiting-shell"], ["recovery", "waiting-shell"], ["manual", "waiting-shell"],
] as const)("preserves the mixed workspace during %s with a %s install", async ([entry, format], context) => {
  const reachable = format === "bad-payload" || format === "admitted" || format === "verified" || format === "stale-holder" || format === "late-refusal" || format === "waiting-shell";
  context.skip(reachable && !process.env.MATRIX_TEST_ZELLIJ_BIN, "needs pinned Zellij and hc");
  const root = await mkdtemp(join(tmpdir(), "mx-downgrade-"));
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const socketPath = join(root, "runtime.sock");
  const store = new TerminalWorkspaceStore({ homePath: home });
  const mixed = await prepareMixedWorkspace(home, store, format === "late-refusal");
  const zellij = mixed.zellij ?? new ZellijCliRuntimeAdapter({ homePath: home });
  let replacementCount = 0;
  if (format === "late-refusal") {
    const create = zellij.createTab.bind(zellij);
    vi.spyOn(zellij, "createTab").mockImplementation((...args) => {
      if (++replacementCount === 2) throw new Error("Fixture host could not allocate a second replacement pane");
      return create(...args);
    });
  }
  const coreSocket = reachable ? mixed.coreSocket! : join(root, "unavailable.sock");
  const herdr = reachable ? mixed.herdr! :
    new HerdrCoreRuntimeAdapter({ homePath: home, socketPath: coreSocket, mode: { managed: false } });
  const runtime = new TerminalRuntime({ store, zellij });
  const migration = new TerminalEngineMigration({
    homePath: home, store, runtime, herdr, zellij, requestedEngine: "herdr",
    directory: join(home, "migration"), seed: join(hostBin, "matrix-terminal-seed"), env: {},
    readStatus: async () => undefined, stopZellijUnits: async () => undefined,
  });
  const control = createEngineMigrationControl(migration);
  const dispatch = vi.fn(control.dispatch);
  const reporter = createEngineStatusReporter({
    engine: "zellij", bindings: { store, herdr }, lostTerminals: () => runtime.lostTerminals(),
    probe: () => ensureHerdrCore({ socketPath: coreSocket, mode: { managed: false } }),
  });
  const health = vi.spyOn(reporter, "health");
  const server = new TerminalRuntimeSocketServer({ socketPath, runtime, engineMigration: dispatch, engineStatus: reporter });
  const restored = new TerminalRuntime({ store: new TerminalWorkspaceStore({ homePath: home }), zellij });
  const restoredRead = vi.spyOn(restored, "listWorkspaces");
  const restoredServer = new TerminalRuntimeSocketServer({ socketPath: join(root, "restored.sock"), runtime: restored });
  try {
    for (const dir of ["app", "app.rollback", "bin", "env", "staging", "archive/app", "app/packages/terminal-runtime/src"]) {
      await mkdir(join(root, dir), { recursive: true });
    }
    for (const [dir, version] of [["app", installed], ["app.rollback", older], ["archive/app", older]]) {
      await writeFile(join(root, dir!, "BUNDLE_VERSION"), version + "\n");
    }
    if (format !== "markerless") await writeFile(join(root, "app", "TERMINAL_ENGINE_ROLLBACK"), "1\n");
    await symlink(resolve("packages/terminal-runtime/src/engine-migration.ts"), join(root, "app/packages/terminal-runtime/src/engine-migration.ts"));
    const generationRoot = join(root, "terminal-runtime/generations");
    const archiveRoot = join(root, "archive/terminal-runtime/generations");
    const generation = await stageTerminalTargetGeneration(root, generationRoot);
    await stageTerminalTargetGeneration(root, archiveRoot);
    if (format === "bad-payload") {
      const badRoot = entry === "explicit" ? archiveRoot : generationRoot;
      await writeFile(join(badRoot, generation.trim(), "zellij"), "damaged payload");
    }
    await writeFile(join(root, "app", "TERMINAL_RUNTIME_GENERATION"), generation);
    if (format !== "pre-generation") {
      for (const dir of ["app.rollback", "archive/app"]) {
        await writeFile(join(root, dir, "TERMINAL_RUNTIME_GENERATION"), generation);
        await writeFile(join(root, dir, "TERMINAL_USER_SYSTEMD_ENABLED"), "1\n");
      }
    }
    const transaction = join(root, "staging/update-transaction");
    const snapshot = join(transaction, "bin/matrix-update");
    const previousLauncher = (await readFile(join(hostBin, "matrix-update"), "utf8")).replaceAll("/opt/matrix", root) + "\n# previous fixture release\n";
    await mkdir(join(root, "staging/update-transaction/bin"), { recursive: true });
    await writeFile(snapshot, previousLauncher, { mode: 0o755 });
    if (entry === "explicit") {
      await writeFile(join(root, "staging/update-transaction/state"), "mutating\n");
      await writeFile(join(root, "staging/update-transaction/candidate-version"), installed + "\n");
    }
    const metadata = JSON.stringify({ version: entry === "recovery" ? older : installed });
    if (entry === "recovery" && format === "admitted") {
      for (const [file, contents] of Object.entries({
        "candidate-version": installed + "\n", "bin.present": "matrix-update\n", "bin.added": "",
        "release-metadata": metadata, "release-metadata.present": "", "rollback-release-metadata.missing": "",
        "systemd.activity": "", "systemd.enablement": "",
      })) await writeFile(join(transaction, file), contents);
    }
    await writeFile(join(root, "release.json"), metadata);
    await writeFile(join(root, "archive/release.json"), JSON.stringify({ version: older }));
    await symlink(resolve("packages/terminal-runtime/src/service.ts"), join(root, "app/packages/terminal-runtime/src/service.ts"));
    await symlink(resolve("node_modules"), join(root, "app/node_modules"));
    if (format === "admitted") {
      const target = join(root, entry === "explicit" ? "archive/app" : "app.rollback");
      await mkdir(join(target, "packages/terminal-runtime/src"), { recursive: true });
      await symlink(resolve("tests/deploy/customer-vps/helpers/previous-terminal-health.ts"), join(target, "packages/terminal-runtime/src/service.ts"));
      await symlink(resolve("node_modules"), join(target, "node_modules"));
      await restoredServer.start();
    }
    const env = { ...process.env, TEST_ROOT: root, TEST_FORMAT: format, MATRIX_HOME: home, MATRIX_TERMINAL_RUNTIME_SOCKET: socketPath,
      MATRIX_APP_DIR: join(root, "app"), MATRIX_NODE_BIN: process.execPath, NODE_OPTIONS: "--conditions=development" };
    await writeFile(join(root, "env/host.env"), "");
    for (const name of ["matrix-update", "matrix-terminal-runtime"]) {
      const source = await readFile(join(hostBin, name), "utf8");
      await writeFile(join(root, "bin", name), source.replaceAll("/opt/matrix", root), { mode: 0o755 });
    }
    if (format === "stale-holder") {
      const workspace = (await store.getRuntimeWorkspace(mixed.workspaceId))!;
      const tab = Object.values(workspace.tabs).find((candidate) => candidate.engine === "herdr")!;
      await store.activateTab({ workspaceId: workspace.id, tabId: tab.id }, {
        tabId: tab.zellijTabId! + 1, paneId: tab.zellijPaneId!,
      });
    }
    const before = await store.getRuntimeWorkspace(mixed.workspaceId);
    const finishRead = format === "waiting-shell" ? await mixed.waitForShellRead() : undefined;
    if (format !== "failed-startup") await server.start();
    let invoke: string;
    if (entry === "explicit") {
      await exec(join(root, "bin/matrix-update"), ["--no-tail", older], { env });
      expect(await readFile(join(root, "app/.update-version"), "utf8")).toBe(older);
      await exec("tar", ["-czf", join(root, "archive.tgz"), "-C", join(root, "archive"), "app", "release.json", "terminal-runtime"]);
      const archive = await readFile(join(root, "archive.tgz"));
      await writeFile(join(root, "app/.update-available.json"), JSON.stringify({
        version: older, sha256: createHash("sha256").update(archive).digest("hex"), size: archive.length, url: "fixture",
      }));
      invoke = format === "admitted" ? "apply_update explicit" :
        'if apply_update explicit; then exit 91; fi; recover_interrupted_update';
    } else if (entry === "manual") {
      await exec(join(root, "bin/matrix-update"), ["--no-tail", "rollback"], { env });
      await writeFile(join(root, "release.json.rollback"), JSON.stringify({ version: older }));
      invoke = "process_rollback_trigger";
    } else if (entry === "recovery") {
      await writeFile(join(root, "staging/update-phase"), "health\n");
      invoke = format === "admitted" ? "write_update_transaction_state prepared && seal_update_transaction && recover_interrupted_update" : "recover_interrupted_update || true";
    } else {
      invoke = 'if terminal_runtime_is_healthy; then echo HEALTH_PASSED; fi';
    }
    const script = join(root, "exercise.sh");
    await writeFile(script, syncAgentHarnessSource().replaceAll("/opt/matrix/bin/matrix-terminal-runtime", join(root, "bin/matrix-terminal-runtime")) + "\n" + host + "\n" + invoke);
    const { stdout, stderr } = await exec("bash", [script], { env, timeout: 15_000 });
    if (format === "admitted") {
      expect(dispatch, stdout + stderr).toHaveBeenCalledWith("rollback", expect.any(AbortSignal));
      expect(stdout, stderr).toContain("SERVICE_STOP");
      expect(restoredRead, stdout + stderr).toHaveBeenCalledOnce();
      expect(await readFile(join(root, "app/BUNDLE_VERSION"), "utf8")).toBe(older + "\n");
      expect(JSON.parse(await readFile(join(root, "release.json"), "utf8")).version).toBe(older);
      if (entry === "recovery") {
        expect(await readFile(join(root, "bin/matrix-update"), "utf8")).toBe(previousLauncher);
        expect(JSON.parse(await readFile(join(root, "app/.update-error.json"), "utf8")).code).toBe("apply_interrupted");
      } else {
        expect(JSON.parse(await readFile(join(root, "release.json.rollback"), "utf8")).version).toBe(installed);
      }
      await mixed.verifyProjected();
      return;
    }
    if (entry === "health") {
      expect(health, stdout + stderr).toHaveBeenCalledOnce();
      expect(stdout.includes("HEALTH_PASSED"), stdout + stderr).toBe(format === "verified");
    } else if (format === "pre-generation" || format === "bad-payload") {
      expect(dispatch, "the older format cannot represent these live sessions").not.toHaveBeenCalled();
      expect(stdout + stderr).toMatch(/generation/i);
    } else if (format === "failed-startup") {
      expect(dispatch).not.toHaveBeenCalled();
      expect(JSON.parse(await readFile(join(root, "app/.update-error.json"), "utf8")).code).toBe("terminal_rollback_blocked");
    } else {
      expect(dispatch, stdout + stderr).toHaveBeenCalledWith("rollback", expect.any(AbortSignal));
    }
    expect(stdout).not.toContain("SERVICE_STOP");
    if (format === "late-refusal") expect(replacementCount).toBe(2);
    expect(await readFile(join(root, "app/BUNDLE_VERSION"), "utf8")).toBe(installed + "\n");
    expect(await readFile(join(root, "release.json"), "utf8")).toBe(metadata);
    if (entry !== "health") {
      expect(JSON.parse(await readFile(join(root, "app/.update-error.json"), "utf8")).code).toBe("terminal_rollback_blocked");
    }
    expect(await readFile(snapshot, "utf8")).toBe(previousLauncher);
    expect(await new TerminalWorkspaceStore({ homePath: home }).getRuntimeWorkspace(mixed.workspaceId)).toEqual(before);
    await finishRead?.();
    await mixed.verify();
  } finally {
    await restoredServer.close();
    await restored.shutdown();
    await server.close();
    await control.close();
    await runtime.shutdown();
    herdr.close();
    await mixed.close();
  }
}, 25_000);
