import { defineCommand, runMain } from "citty";
import { normalizeLeadingGlobalFlags } from "./global-flags.js";
import { shouldRunStandaloneDaemon } from "./standalone-runtime.js";
import { getCliTelemetry } from "./telemetry.js";
import { resolveCliVersion } from "./version.js";

import { subCommands } from "./commands-table.js";


const main = defineCommand({
  meta: {
    name: "matrixos",
    version: resolveCliVersion(),
    description: "Matrix OS CLI — file sync, shell sessions, and instance access",
  },
  subCommands,
});

const rawArgs = normalizeLeadingGlobalFlags(process.argv.slice(2));

if (shouldRunStandaloneDaemon(rawArgs)) {
  const { startDaemon } = await import("../daemon/index.js");
  await startDaemon();
} else {
  // Anonymous usage telemetry (no-op without a PostHog token; opt out with
  // MATRIX_NO_TELEMETRY). Only the resolved command name and an argument count
  // are captured -- never argument values or paths. Unknown first tokens are
  // reported as "unknown" so typos cannot leak file names.
  const telemetry = getCliTelemetry({ machineOutput: rawArgs.includes("--json") });
  const firstPositional = rawArgs.find((arg) => !arg.startsWith("-"));
  const commandName = firstPositional
    ? Object.hasOwn(subCommands, firstPositional)
      ? firstPositional
      : "unknown"
    : "root";
  telemetry.captureCommandRun(commandName, Math.max(rawArgs.length - (firstPositional ? 1 : 0), 0));

  try {
    await runMain(main, { rawArgs });
  } finally {
    await telemetry.shutdown();
  }
}
