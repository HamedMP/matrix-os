import { spawnSync } from "node:child_process";
import { defineCommand } from "citty";
import { formatCliError } from "../output.js";

type Inspection = "status" | "health" | "capacity" | "device-policy";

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
        const missing = (result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
        const message = missing
          ? "Install matrix-node on this computer and make it available on PATH."
          : "The local matrix-node command could not finish.";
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
  meta: { name: "node", description: "Inspect the Matrix compute node on this computer" },
  subCommands: {
    status: inspection("status", "Show whether this computer is paired"),
    health: inspection("health", "Check readiness and show how to fix failed checks"),
    capacity: inspection("capacity", "Show this computer's CPU, memory, disk and power headroom"),
    tailscale: defineCommand({
      meta: { name: "tailscale", description: "Inspect this node's Tailscale connection" },
      subCommands: {
        status: inspection("status", "Show system and node-managed Tailscale status", ["tailscale"]),
      },
    }),
    "device-policy": inspection("device-policy", "Show the administrator's device policy"),
  },
});
