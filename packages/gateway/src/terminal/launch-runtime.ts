import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { hostedLaunchRepoRecorder, loadInstalledTerminalRuntimeGeneration } from "@matrix-os/terminal-runtime";
import { validateTerminalClosure } from "@matrix-os/terminal-runtime/generation-closure";
import type { Kysely } from "kysely";
import type { ChatDatabase } from "../chat/database.js";
import type { OwnerCollaborationDatabase } from "../collaboration/database.js";
import { hasTerminalCollaborationBinding } from "../collaboration/terminal-bindings.js";
import type { RoutineCliRuntime } from "../bots/routine-cli-runtime.js";
import type { TerminalWorkspaceRouteRuntime } from "../shell/workspace-routes.js";
import { createCanonicalTerminalLaunch } from "./canonical-launch.js";
import { createTerminalHostService } from "./host-service.js";
import { createTerminalNativeLauncher } from "./native-launch.js";
import type { TerminalTabCredentials } from "../terminal-agent/tab-credential.js";
import type { FeatureGate } from "../public-api/feature-gate.js";
/** Startup preflight only. Missing proof/package/manager preserves ordinary fixed
 * native launching. No fallback is attempted after a host may have dispatched. */
export async function createTerminalLaunchRuntime<Runtime extends TerminalWorkspaceRouteRuntime>(options: {
  homePath: string; runtime: Runtime; ownerIds: readonly string[]; computerId: string;
  credentials?: TerminalTabCredentials;
  routines?: { runtime: RoutineCliRuntime; binPath: string; endpoint: string; ownerDb: Kysely<ChatDatabase> };
}, featureGate?: Pick<FeatureGate, "isEnabled">) {
  const runtimeRoot = process.env.MATRIX_TERMINAL_RUNTIME_ROOT ?? "/opt/matrix/terminal-runtime";
  let generation = "unavailable", host: ReturnType<typeof createTerminalHostService> | undefined;
  let claudeSessionHook: Parameters<typeof createTerminalNativeLauncher>[0]["claudeSessionHook"];
  try {
    if (process.platform !== "linux") throw new Error("Native terminal proof unavailable");
    generation = await loadInstalledTerminalRuntimeGeneration(process.env.MATRIX_APP_DIR ?? "/opt/matrix/app", { terminalRuntimeRoot: runtimeRoot });
    const generationDirectory = join(runtimeRoot, "generations", generation);
    const closure = await validateTerminalClosure(generationDirectory, generation);
    const uid = process.getuid?.(); if (uid === undefined) throw new Error("Native terminal proof unavailable");
    await promisify(execFile)("/usr/bin/systemctl", ["--user", "show", "--property=Version"], { timeout: 5000, maxBuffer: 8192,
      env: { HOME: options.homePath, PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus` } });
    host = createTerminalHostService({ homePath: options.homePath, generation, runtimeRoot });
    const hook = "terminal-claude-session-hook.mjs";
    if (closure.assets.some(asset => asset.path === hook)) claudeSessionHook = { node: join(generationDirectory, "node"), hook: join(generationDirectory, hook) };
  } catch (error) { console.warn("[terminal-launch] Routine source prerequisite unavailable", error instanceof Error ? error.name : "UnknownError"); }
  const launcher = createTerminalNativeLauncher({ homePath: options.homePath, claudeSessionHook });
  const { routines, ...launchOptions } = options;
  const nativeLauncher = {
    ...launcher,
    async buildObservedClaude(cwd: string) {
      if (!claudeSessionHook) return undefined;
      try {
        return await featureGate?.isEnabled("studio_v2_agents") ? await launcher.buildObservedClaude(cwd) : undefined;
      } catch (error) {
        console.warn("[terminal-launch] Native session hook unavailable", error instanceof Error ? error.name : "UnknownError");
        return undefined;
      }
    },
  };
  const admission = createCanonicalTerminalLaunch({ ...launchOptions, host, launcher: nativeLauncher, generation,
    launchRepo: hostedLaunchRepoRecorder(options.homePath, "native"),
    ...(routines ? { routines: { runtime: routines.runtime, binPath: routines.binPath, endpoint: routines.endpoint,
      // The collaboration and Bot tables share the same owner database. Reuse the
      // action transaction when provided instead of borrowing a second pooled connection.
      isShared: (ref, incarnation, trx) => hasTerminalCollaborationBinding((trx ?? routines.ownerDb) as unknown as Kysely<OwnerCollaborationDatabase>, ref, incarnation),
    } } : {}),
  });
  const resumeBindings = { terminal: options.runtime, terminalNativeSessions: { computerId: options.computerId, read: admission.readNativeSession } };
  return { admission, resumeBindings, hermesStatus: () => launcher.status("hermes"), async close() { await admission.close(); await host?.close(); } };
}
