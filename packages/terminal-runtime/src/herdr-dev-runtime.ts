// Source-checkout terminal runtime (spec 2772 A2): herdr-core only, no systemd
// units, no installed generation and no Zellij. Used by the dev build so a
// local gateway gets real terminals. A Matrix computer never runs this mode.
//
// It talks to a private core session (HC_SESSION=matrix-dev by default), so
// the developer's own herdr-core and its terminals are never touched.
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { createEngineRoutingAdapter } from "./engine-routing-adapter.js";
import { createEngineStatusReporter } from "./engine-status.js";
import { TerminalExitRecorder } from "./exit-recorder.js";
import { HerdrCoreRuntimeAdapter } from "./herdr-core-adapter.js";
import { ensureHerdrCore, herdrCoreSocketPath, HerdrCoreUnavailableError, type HerdrCoreMode } from "./herdr-core-service.js";
import { resolveTerminalRuntimeLimits } from "./runtime-config.js";
import { TerminalRuntime } from "./runtime.js";
import { hostedLaunchRepoRecorder } from "./hosted-launch-repo-facts.js";
import { runBestEffortTerminalShutdown } from "./service-shutdown.js";
import { TerminalRuntimeSocketServer } from "./socket-server.js";
import { TerminalWorkspaceStore } from "./workspace-store.js";
import { createTerminalAgentStatusIndex } from "./agent-status.js";
import { createTerminalDirectory } from "./terminal-directory.js";
import { createTerminalSearch } from "./terminal-search.js";
import { herdrImportFromEnv } from "./herdr-import.js";
import { herdrAdoptionFromEnv } from "./herdr-import-wiring.js";
import { homedir } from "node:os";

/** Herdr import (phase 1) for the dev runtime, behind MATRIX_HERDR_IMPORT=1. */
function withHerdrImport(env: NodeJS.ProcessEnv): { herdrImport?: ReturnType<typeof herdrImportFromEnv> & object } {
  const herdrImport = herdrImportFromEnv(env, homedir());
  return herdrImport ? { herdrImport } : {};
}

const run = promisify(execFile);
const DEV_SESSION = "matrix-dev";
const VERSION_OUTPUT = /^hc ([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6})\s*$/;

export interface HerdrDevRuntimeOptions {
  homePath: string;
  socketPath: string;
  env: NodeJS.ProcessEnv;
}

/** The dev core's environment: the developer's own, with a private session. */
export function herdrDevCoreEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // A runtime started from inside a herdr terminal must not inherit that terminal's identity.
    if (typeof value === "string" && !key.startsWith("HC_")) base[key] = value;
  }
  const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || `/run/user/${process.getuid?.() ?? 0}`;
  return { ...base, XDG_RUNTIME_DIR: runtimeDir, HC_SESSION: env.MATRIX_HERDR_DEV_SESSION?.trim() || DEV_SESSION };
}

export async function herdrDevCoreMode(env: NodeJS.ProcessEnv): Promise<{ mode: HerdrCoreMode; socketPath: string }> {
  const coreEnv = herdrDevCoreEnv(env);
  const binary = env.MATRIX_HERDR_CORE_BIN?.trim() || "hc";
  const { stdout } = await run(binary, ["--version"], { env: coreEnv, timeout: 5_000 });
  const version = VERSION_OUTPUT.exec(stdout.trim())?.[1];
  if (!version) throw new HerdrCoreUnavailableError("incompatible");
  return {
    socketPath: herdrCoreSocketPath(coreEnv),
    mode: {
      managed: true,
      expectedVersion: version,
      // `hc server start` detaches the core and returns; programs live in its holders.
      startUnit: async () => { await run(binary, ["server", "start"], { env: coreEnv, timeout: 15_000 }); },
    },
  };
}

export async function runHerdrDevRuntime(options: HerdrDevRuntimeOptions): Promise<void> {
  if ((options.env.MATRIX_TERMINAL_ENGINE ?? "herdr").trim() !== "herdr") {
    throw new Error("MATRIX_TERMINAL_RUNTIME_DEV=1 runs herdr-core only; set MATRIX_TERMINAL_ENGINE=herdr");
  }
  const { mode, socketPath: herdrSocket } = await herdrDevCoreMode(options.env);
  await ensureHerdrCore({ socketPath: herdrSocket, mode });
  await mkdir(join(options.homePath, "system"), { recursive: true });
  const herdr = new HerdrCoreRuntimeAdapter({ socketPath: herdrSocket, homePath: options.homePath, mode });
  const store = new TerminalWorkspaceStore({ homePath: options.homePath, newWorkspaceEngine: "herdr" });
  // Herdr import (spec 2772 phase 3c): adopted spaces run on the owner's own cores.
  const adoption = herdrAdoptionFromEnv(options.env, { store, homePath: options.homePath });
  await adoption?.restore();
  const exits = new TerminalExitRecorder({ directory: join(options.homePath, "system", "terminal-workspaces", "exits") });
  await exits.prepareForStartup();
  const runtime = new TerminalRuntime({
    store,
    exits,
    launchRepo: hostedLaunchRepoRecorder(options.homePath, "runtime", options.env),
    zellij: createEngineRoutingAdapter({ herdr, ...(adoption ? { herdrFor: (session: string) => adoption.herdrFor(session) } : {}) }),
    ...resolveTerminalRuntimeLimits(options.env),
  });
  await runtime.restoreAll();
  const agentStatus = createTerminalAgentStatusIndex({
    homePath: options.homePath, store, herdr,
    ...(adoption ? { herdrFor: (session: string) => adoption.herdrFor(session) } : {}),
  });
  const directory = createTerminalDirectory({ store, agentStatus });
  const search = createTerminalSearch({
    directory,
    ends: store,
    capture: async (ref, lines, signal) => {
      const screen = await runtime.captureScreen({ ...ref, lines }, signal);
      return screen ? [...screen.scrollback, ...screen.viewport] : null;
    },
  });
  const server = new TerminalRuntimeSocketServer({
    socketPath: options.socketPath,
    runtime,
    agentStatus,
    directory,
    search,
    engineStatus: createEngineStatusReporter({ engine: "herdr", probe: () => ensureHerdrCore({ socketPath: herdrSocket, mode }) }),
    ...withHerdrImport(options.env),
    ...(adoption ? { herdrAdoption: adoption } : {}),
  });
  await server.start();
  console.info("[terminal-runtime] dev runtime ready on herdr-core", { socket: options.socketPath });
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close();
    await runBestEffortTerminalShutdown(() => runtime.shutdown());
    herdr.close();
  };
  process.once("SIGTERM", () => { void close().then(() => process.exit(0)); });
  process.once("SIGINT", () => { void close().then(() => process.exit(0)); });
}
