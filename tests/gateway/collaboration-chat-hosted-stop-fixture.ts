import { randomUUID } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import type { ScopeRuntimeLaunchBinding } from "@matrix-os/scope-runtime";
import { SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID, SCOPE_RUNTIME_BOT_ADAPTER_ID, SCOPE_RUNTIME_BOT_HARNESS_VERSION } from "@matrix-os/scope-runtime/bot-profile";
import { createScopeRuntimeClient } from "../../packages/gateway/src/collaboration/scope-runtime-client.js";
import { createScopeRuntimeController } from "../../packages/scope-runtime/src/supervisor.js";
import { createSystemdScopeRuntimeLauncher, type ScopeRuntimeCommandRunner } from "../../packages/scope-runtime/src/systemd-launcher.js";
import { createScopeRuntimeServer } from "../../packages/scope-runtime/src/server.js";
import { createUnixSocketTempDir } from "../helpers/unix-socket-temp.js";

/** Real launcher, supervisor and private gateway transport. Only systemd and its cgroup files are simulated. */
export async function mountGroupBotHostedStop(binding: ScopeRuntimeLaunchBinding) {
  const root = await createUnixSocketTempDir();
  const stateRoot = join(root, "state");
  const sdkDirectory = join(root, "sdk");
  const nativeDirectory = join(root, "native");
  const botRuntimeDirectory = join(root, "bot-runtime");
  const workerFile = join(root, "worker.js");
  const brokerSocket = join(root, "broker.sock");
  const socketPath = join(root, "supervisor.sock");
  const sandboxRoot = join(root, "projects");
  const workspace = join(sandboxRoot, "shared");
  const runtimeHandle = `runtime_${"a".repeat(32)}`;
  const unit = `matrix-scope-runtime-${runtimeHandle.slice("runtime_".length)}.service`;
  const cgroupRoot = join(root, "cgroup");
  const cgroup = join(cgroupRoot, "system.slice", unit);
  const broker = createServer();
  let original: Awaited<ReturnType<typeof createScopeRuntimeController>> | undefined;
  let server: ReturnType<typeof createScopeRuntimeServer> | undefined;
  const client = createScopeRuntimeClient({ socketPath, profileCatalog: {}, timeoutMs: 2_000 });
  let hasExited = false;
  let stopCommands = 0;
  const close = async () => {
    await client.close();
    await server?.close();
    await original?.close();
    if (broker.listening) await new Promise<void>((resolve) => broker.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  };
  try {
    await Promise.all([sdkDirectory, nativeDirectory, botRuntimeDirectory, workspace, cgroup].map(path => mkdir(path, { recursive: true })));
    await writeFile(join(nativeDirectory, "claude"), "#!/bin/sh\nexit 0\n");
    await chmod(join(nativeDirectory, "claude"), 0o755);
    await writeFile(join(sdkDirectory, "sdk.mjs"), "export {};\n");
    await writeFile(join(botRuntimeDirectory, "bot-worker.mjs"), "export {};\n");
    await writeFile(workerFile, "export {};\n");
    await writeFile(join(cgroupRoot, "cgroup.controllers"), "cpu memory pids\n");
    await writeFile(join(cgroup, "cgroup.events"), "populated 1\n");
    await writeFile(join(cgroup, "cgroup.procs"), "91\n");
    await new Promise<void>((resolve, reject) => { broker.once("error", reject); broker.listen(brokerSocket, resolve); });
    const runCommand: ScopeRuntimeCommandRunner = async (command, args) => {
      if (command === "/usr/bin/systemd-run") {
        await writeFile(join(stateRoot, "runtimes", runtimeHandle.slice("runtime_".length), "ready"), `${runtimeHandle}\n`);
      } else if (args[0] === "show") {
        return { stdout: [`Id=${unit}`, "LoadState=loaded", `ActiveState=${hasExited ? "inactive" : "deactivating"}`,
          `SubState=${hasExited ? "dead" : "stop-sigterm"}`, `MainPID=${hasExited ? "0" : "91"}`, "ControlPID=0",
          `TasksCurrent=${hasExited ? "0" : "1"}`, `ControlGroup=/system.slice/${unit}`, "Job="].join("\n") + "\n" };
      } else if (args[0] === "stop") {
        stopCommands += 1;
      }
      return { stdout: args[0] === "is-active" ? "active\n" : "" };
    };
    const controller = (executionGeneration: string) => createScopeRuntimeController({ executionGeneration, createRuntimeHandle: () => runtimeHandle,
      launcher: createSystemdScopeRuntimeLauncher({ stateRoot, sdkDirectory, nativeDirectory, workerFile, brokerSocket,
        botRuntimeDirectory, nodeBinary: process.execPath, managedPiSandboxRoots: [sandboxRoot], runCommand,
        stopInspection: { cgroupRoot, timeoutMs: 200, pollMs: 2 } }) });
    original = await controller("7");
    const launched = await original.handle({ version: 1, type: "runtime.create", requestId: randomUUID(), binding,
      scopeHandle: binding.scopeHandle, profileId: SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID, workload: "bot_agent",
      adapterId: SCOPE_RUNTIME_BOT_ADAPTER_ID, harnessVersion: SCOPE_RUNTIME_BOT_HARNESS_VERSION,
      sandbox: { version: 1, scopeHandle: binding.scopeHandle, actorId: "user_group_member", network: "broker_only",
        worktree: { hostPath: workspace, mode: "rw", fingerprint: "a".repeat(64) } } });
    if (launched.type !== "runtime.result" || !launched.ok || launched.state !== "running") throw new Error("Hosted fixture did not launch");
    // Replace the controller without closing the old one first, as in a restart that lost its RPC response.
    server = createScopeRuntimeServer({ socketPath, controller: await controller("8") });
    await server.start();
    return { client, close, stopCommands: () => stopCommands, async exit() {
      await writeFile(join(cgroup, "cgroup.events"), "populated 0\n");
      await writeFile(join(cgroup, "cgroup.procs"), "");
      hasExited = true;
    } };
  } catch (error: unknown) {
    await close();
    throw error;
  }
}
