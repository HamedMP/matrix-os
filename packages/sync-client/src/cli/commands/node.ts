import { spawnSync } from "node:child_process";
import { defineCommand } from "citty";
import { formatCliError } from "../output.js";

type Inspection = "status" | "health" | "capacity" | "device-policy";

function nodeUnavailable(error: NodeJS.ErrnoException | undefined) {
  return error?.code === "ENOENT"
    ? "Install matrix-node on this computer and make it available on PATH."
    : "The local matrix-node command could not finish.";
}

function runLifecycle(args: string[]): void {
  // The native updater owns its health deadline and rollback. Let it finish
  // without a second timer that could kill it during recovery.
  const result = spawnSync("matrix-node", args, { stdio: "inherit", windowsHide: true });
  if (result.error || result.status === null) {
    console.error(nodeUnavailable(result.error));
    process.exitCode = 6;
    return;
  }
  process.exitCode = result.status;
}

function inspection(name: Inspection, description: string, prefix: readonly string[] = []) {
  return defineCommand({
    meta: { name, description },
    args: { json: { type: "boolean", description: "Print the node's JSON report" } },
    run({ args }) {
      const nativeArgs = [...prefix, name];
      if (args.json) nativeArgs.push("--json");
      const result = spawnSync("matrix-node", nativeArgs, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30_000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      });
      if (result.error || result.status === null) {
        const message = nodeUnavailable(result.error);
        console.error(args.json ? formatCliError("node_unavailable", message) : message);
        process.exitCode = 6;
        return;
      }
      // Health prints the diagnostic report even when a readiness check fails.
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      process.exitCode = result.status;
    },
  });
}

export const nodeCommand = defineCommand({
  meta: { name: "node", description: "Manage the Matrix compute node on this computer" },
  subCommands: {
    status: inspection("status", "Show whether this computer is paired"),
    health: inspection("health", "Check readiness and show how to fix failed checks"),
    capacity: inspection("capacity", "Show this computer's CPU, memory, disk and power headroom"),
    update: defineCommand({
      meta: { name: "update", description: "Install the newest signed node release with automatic rollback" },
      args: {
        channel: { type: "string", description: "Release channel (stable or preview)" },
        wait: { type: "string", description: "Seconds to wait for the updated node to become healthy" },
      },
      run({ args }) {
        const native = ["update"];
        if (args.channel !== undefined) native.push("--channel", args.channel);
        if (args.wait !== undefined) native.push("--wait", args.wait);
        runLifecycle(native);
      },
    }),
    rollback: defineCommand({
      meta: { name: "rollback", description: "Restore the node version that ran before the last update" },
      run: () => runLifecycle(["rollback"]),
    }),
    disconnect: defineCommand({
      meta: { name: "disconnect", description: "Disconnect this node and revoke its pairing" },
      args: {
        yes: { type: "boolean", description: "Confirm disconnection" },
        local: { type: "boolean", description: "Clear local pairing while offline" },
      },
      run({ args }) {
        const native = ["disconnect"];
        if (args.yes) native.push("--yes");
        if (args.local) native.push("--local");
        runLifecycle(native);
      },
    }),
    tailscale: defineCommand({
      meta: { name: "tailscale", description: "Inspect this node's Tailscale connection" },
      subCommands: {
        status: inspection("status", "Show system and node-managed Tailscale status", ["tailscale"]),
      },
    }),
    "device-policy": inspection("device-policy", "Show the administrator's device policy"),
  },
});
