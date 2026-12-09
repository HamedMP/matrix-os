import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCommand, runCommand } from "citty";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { subCommands } from "../../src/cli/commands-table.js";

const cli = defineCommand({ subCommands });
let directory: string;
let priorExitCode: typeof process.exitCode;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "matrix-node-cli-"));
  priorExitCode = process.exitCode;
  vi.stubEnv("PATH", directory);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = priorExitCode;
  await rm(directory, { recursive: true, force: true });
});

it.each(["status", "capacity", "device-policy", "health"])("forwards local node %s and its JSON report", async (verb) => {
  await writeFile(join(directory, "matrix-node"), `#!/bin/sh
[ "$#" = 2 ] && [ "$1" = ${verb} ] && [ "$2" = --json ] || exit 17
printf '{"probe":"%s"}\\n' "$1"
`, { mode: 0o755 });
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await runCommand(cli, { rawArgs: ["node", verb, "--json"] });
  expect(output).toHaveBeenCalledWith(JSON.stringify({ probe: verb }) + "\n");
  expect(process.exitCode ?? 0).toBe(0);
});

it("retains the failed health report, diagnostics and native exit code in text mode", async () => {
  await writeFile(join(directory, "matrix-node"), `#!/bin/sh
[ "$#" = 1 ] && [ "$1" = health ] || exit 17
printf 'Platform unreachable\\n'
printf 'Health checks failed: platform.\\n' >&2
exit 1
`, { mode: 0o755 });
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const error = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await runCommand(cli, { rawArgs: ["node", "health"] });
  expect(output).toHaveBeenCalledWith("Platform unreachable\n");
  expect(error).toHaveBeenCalledWith("Health checks failed: platform.\n");
  expect(process.exitCode).toBe(1);
});

it("explains a missing local node with a machine-readable error", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await runCommand(cli, { rawArgs: ["node", "status", "--json"] });
  expect(JSON.parse(error.mock.calls[0][0])).toMatchObject({ error: { code: "node_unavailable" } });
  expect(process.exitCode).toBe(6);
});

it("reports Tailscale status for this node using the read-only native subcommand", async () => {
  const report = { installed: true, userspaceEnabled: false, policyAllows: false };
  await writeFile(join(directory, "matrix-node"), `#!/bin/sh
[ "$#" = 3 ] && [ "$1" = tailscale ] && [ "$2" = status ] && [ "$3" = --json ] || exit 17
echo '${JSON.stringify(report)}'
`, { mode: 0o755 });
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await runCommand(cli, { rawArgs: ["node", "tailscale", "status", "--json"] });
  expect(output).toHaveBeenCalledWith(JSON.stringify(report) + "\n");
  expect(process.exitCode ?? 0).toBe(0);
});
