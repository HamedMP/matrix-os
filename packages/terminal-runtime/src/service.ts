import { createNativeTerminalHosts } from "./native-host-lifecycle.js";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod/v4";
import { migrateTerminalWorkspaces, rollbackTerminalWorkspaceMigration } from "./migration.js";
import { initializeMatrixZellijConfig } from "./zellij-bootstrap.js";
import { TerminalRuntime } from "./runtime.js";
import { TerminalRuntimeSocketClient } from "./socket-client.js";
import { TerminalRuntimeSocketServer } from "./socket-server.js";
import { TerminalExitRecorder } from "./exit-recorder.js";
import { TerminalWorkspaceStore } from "./workspace-store.js";
import { createTerminalAgentStatusIndex } from "./agent-status.js";
import { createEngineStatusReporter, herdrHealthFailure, resolveTerminalEngine } from "./engine-status.js";
import { ensureHerdrCore, herdrCoreSocketPath, HerdrCoreUnavailableError, readPinnedHerdrCoreVersion } from "./herdr-core-service.js";
import { HerdrCoreRuntimeAdapter } from "./herdr-core-adapter.js";
import { createEngineRoutingAdapter } from "./engine-routing-adapter.js";
import { runHerdrDevRuntime } from "./herdr-dev-runtime.js";
import { createTerminalDirectory } from "./terminal-directory.js";
import { createTerminalSearch } from "./terminal-search.js";
import { ZellijCliRuntimeAdapter } from "./zellij-adapter.js";
import { resolveTerminalRuntimeLimits } from "./runtime-config.js";
import { startHeldPaneExitSweep } from "./held-pane-exit-sweep.js";
import { startTerminalOrphanSweepLifecycle } from "./orphan-sweep-lifecycle.js";
import { runBestEffortTerminalShutdown } from "./service-shutdown.js";
import {
  createUserSystemdTerminalRuntime,
  loadInstalledTerminalRuntimeGeneration,
} from "./user-systemd-controller.js";
import { createUserSystemdWorkspaceLifecycle } from "./user-systemd-workspace.js";
import {
  assertTerminalRuntimeDirectory,
  createTerminalRuntimeEnvironment,
} from "./runtime-environment.js";

const ProjectConfigSchema = z.object({
  id: z.string().min(1).max(160),
  localPath: z.string().min(1).max(4096),
}).passthrough();
const MAX_PROJECT_CONFIG_BYTES = 1024 * 1024;

async function listProjects(homePath: string): Promise<Array<{ id: string; cwd: string }>> {
  const directory = join(homePath, "projects");
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const projects: Array<{ id: string; cwd: string }> = [];
  for (const entry of entries.slice(0, 10_000)) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const path = join(directory, entry.name, "config.json");
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_PROJECT_CONFIG_BYTES) continue;
      const project = ProjectConfigSchema.parse(JSON.parse(await readFile(path, "utf8")));
      projects.push({ id: project.id, cwd: project.localPath });
    } catch (error) {
      console.error("[terminal-runtime] project metadata skipped", error);
    }
  }
  return projects;
}

async function main(): Promise<void> {
  const homePath = resolve(process.env.MATRIX_HOME ?? process.env.HOME ?? "/home/matrix/home");
  const socketPath = process.env.MATRIX_TERMINAL_RUNTIME_SOCKET ?? "/run/matrix/terminal-runtime.sock";
  const mode = process.argv[2];
  if (mode === "--health-check") {
    const client = new TerminalRuntimeSocketClient({ socketPath, timeoutMs: 5_000 });
    await client.listWorkspaces();
    return;
  }
  // For the updater, after `--health-check` passed: exits non-zero when a core restart
  // left the core on another version or saved herdr tabs without their terminals.
  if (mode === "--herdr-health-check") {
    const client = new TerminalRuntimeSocketClient({ socketPath, timeoutMs: 10_000 });
    const failure = herdrHealthFailure(await client.engineStatus());
    if (failure) throw new Error(failure);
    return;
  }
  // Source checkout (dev build): herdr-core only, no systemd units, no Zellij (spec 2772 A2).
  if (process.env.MATRIX_TERMINAL_RUNTIME_DEV === "1") {
    await runHerdrDevRuntime({ homePath, socketPath, env: process.env });
    return;
  }
  const appDir = resolve(process.env.MATRIX_APP_DIR ?? "/opt/matrix/app");
  const terminalRuntimeRoot = resolve(process.env.MATRIX_TERMINAL_RUNTIME_ROOT ?? "/opt/matrix/terminal-runtime");
  const uid = process.getuid?.();
  if (uid == null) throw new Error("terminal_runtime_uid_unavailable");
  const runtimeEnvironment = createTerminalRuntimeEnvironment({ homePath, uid });
  await assertTerminalRuntimeDirectory(runtimeEnvironment.XDG_RUNTIME_DIR!, uid);
  const generation = await loadInstalledTerminalRuntimeGeneration(appDir, { terminalRuntimeRoot });
  const controller = createUserSystemdTerminalRuntime({
    homePath,
    uid,
    env: runtimeEnvironment,
    generation,
    terminalRuntimeRoot,
    generationLockHelperPath: "/opt/matrix/bin/matrix-terminal-generation-gc.py",
  });
  await controller.assertInstallationReady();
  const zellij = new ZellijCliRuntimeAdapter({
    homePath,
    env: runtimeEnvironment,
    binaryPath: join(terminalRuntimeRoot, "generations", generation, "zellij"),
    workspaceLifecycle: createUserSystemdWorkspaceLifecycle({
      homePath,
      controller,
      terminalRuntimeRoot,
    }),
  });
  if (mode === "--rollback") {
    await rollbackTerminalWorkspaceMigration({ homePath, cutover: zellij });
    return;
  }
  // Migration starts Zellij in ExecStartPre, before the gateway can initialize it.
  await initializeMatrixZellijConfig(homePath);
  await migrateTerminalWorkspaces({ homePath, projects: await listProjects(homePath), cutover: zellij });
  if (mode === "--migrate-only") return;

  // herdr-core readiness (spec 2772 A1). It never gates Zellij terminals.
  const herdrVersion = await readPinnedHerdrCoreVersion(process.env).catch((error: unknown) => {
    console.warn("[terminal-runtime] herdr-core version unreadable:", error instanceof Error ? error.name : "UnknownError");
    return null;
  });
  const herdrMode = herdrVersion
    ? {
        managed: true as const, expectedVersion: herdrVersion,
        startUnit: () => controller.startHerdrCore(), restartUnit: () => controller.startHerdrCore(true),
      }
    : null;
  const herdrSocketPath = herdrCoreSocketPath({ XDG_RUNTIME_DIR: runtimeEnvironment.XDG_RUNTIME_DIR });
  const requestedEngine = resolveTerminalEngine(process.env);
  if (requestedEngine === "herdr" && !herdrMode) {
    console.warn("[terminal-runtime] MATRIX_TERMINAL_ENGINE=herdr but no herdr-core is bundled; new workspaces stay on zellij");
  }
  const newWorkspaceEngine = requestedEngine === "herdr" && herdrMode ? "herdr" : "zellij";
  const herdr = herdrMode ? new HerdrCoreRuntimeAdapter({ socketPath: herdrSocketPath, homePath, mode: herdrMode }) : undefined;
  const store = new TerminalWorkspaceStore({ homePath, newWorkspaceEngine });
  // Next to the workspace state, private to the owner (spec 2706).
  const exits = new TerminalExitRecorder({ directory: join(homePath, "system", "terminal-workspaces", "exits") });
  // An unusable exit directory must not stop the service: commands then launch without it.
  await exits.prepareForStartup();
  const runtime = new TerminalRuntime({
    store,
    exits,
    nativeHosts: createNativeTerminalHosts({ homePath, runtimeRoot: terminalRuntimeRoot }),
    zellij: createEngineRoutingAdapter({ zellij, ...(herdr ? { herdr } : {}) }),
    ...resolveTerminalRuntimeLimits(process.env),
  });
  await runtime.restoreAll();
  const engineStatus = createEngineStatusReporter({
    engine: newWorkspaceEngine,
    lostTerminals: () => runtime.lostTerminals(),
    probe: async () => {
      if (!herdrMode) throw new HerdrCoreUnavailableError("not_installed");
      return ensureHerdrCore({ socketPath: herdrSocketPath, mode: herdrMode });
    },
  });
  const agentStatus = createTerminalAgentStatusIndex({ homePath, store, ...(herdr ? { herdr } : {}) });
  // Project folders name address spaces; read at most every 30 s.
  let projectFolders: { at: number; folders: Map<string, string> } | null = null;
  const directory = createTerminalDirectory({
    store,
    agentStatus,
    projectFolder: async (projectId) => {
      if (!projectFolders || Date.now() - projectFolders.at > 30_000) {
        projectFolders = { at: Date.now(), folders: new Map((await listProjects(homePath)).map((project) => [project.id, project.cwd])) };
      }
      return projectFolders.folders.get(projectId);
    },
  });
  const search = createTerminalSearch({
    directory,
    ends: store,
    capture: async (ref, lines, signal) => {
      const screen = await runtime.captureScreen({ ...ref, lines }, signal);
      return screen ? [...screen.scrollback, ...screen.viewport] : null;
    },
  });
  const server = new TerminalRuntimeSocketServer({
    socketPath,
    runtime,
    agentStatus,
    engineStatus,
    directory,
    search,
  });
  await server.start();
  const orphanSweep = startTerminalOrphanSweepLifecycle({
    intervalMs: 15 * 60 * 1_000,
    sweep: () => controller.sweepOrphanedSessions(),
    logCompleted: (result) => {
      console.info("[terminal-runtime]", {
        event: "terminal.runtime.orphan.sweep.completed",
        ...result,
      });
    },
    logFailed: (error) => {
      console.warn(
        "[terminal-runtime] orphan sweep failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
    },
  });
  // Zellij keeps a command tab's pane open after its program exits and sends no
  // pane_closed. New command tabs write an exit file, read every 2 s without a
  // Zellij call; tabs from older state are still noticed by asking Zellij.
  const heldPaneExits = startHeldPaneExitSweep({
    intervalMs: 2_000,
    sweep: async () => {
      // An unreadable exit directory must not stop the Zellij sweep for older tabs.
      await runtime.sweepRecordedExits().catch((error: unknown) => {
        console.warn("[terminal-runtime] exit file pass failed:", error instanceof Error ? error.name : "UnknownError");
      });
      return runtime.sweepHeldPaneExits();
    },
    logFailed: (error) => {
      console.warn("[terminal-runtime] held-pane exit sweep failed:", error instanceof Error ? error.name : "UnknownError");
    },
  });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close();
    await heldPaneExits.close();
    await orphanSweep.close();
    await runBestEffortTerminalShutdown(() => runtime.shutdown());
    herdr?.close();
    search.close();
  };
  process.once("SIGTERM", () => { void close().then(() => process.exit(0)); });
  process.once("SIGINT", () => { void close().then(() => process.exit(0)); });
}

void main().catch((error: unknown) => {
  console.error("[terminal-runtime] fatal startup failure", error);
  process.exit(1);
});
