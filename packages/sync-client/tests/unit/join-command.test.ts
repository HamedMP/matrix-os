import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineCommand, runCommand } from "citty";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { subCommands } from "../../src/cli/commands-table.js";

const cli = defineCommand({ subCommands });
const launcher = fileURLToPath(new URL("../../bin/matrix.mjs", import.meta.url));
let dir: string;
let priorExit: typeof process.exitCode;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "matrix-join-cli-"));
  priorExit = process.exitCode;
  vi.stubEnv("PATH", dir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = priorExit;
  await rm(dir, { recursive: true, force: true });
});

it("shows the native prompt before approval and preserves the final failure report", async () => {
  await writeFile(join(dir, "matrix-node"), `#!${process.execPath}
const expected = ["pair", "--pair", "K7M4-P9Q2", "--qr", "--tailscale", "--json"];
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(expected)) process.exit(17);
console.log('{"event":"code"}');
setTimeout(() => process.exit(18), 3000);
process.stdin.once("data", (chunk) => {
  if (chunk.toString().trim() !== "seen") process.exit(19);
  console.error("Approval expired");
  process.exit(3);
});
`, { mode: 0o755 });
  const result = await new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(process.execPath, [launcher, "join", "--pair", "K7M4-P9Q2", "--qr", "--tailscale", "--json"], {
      cwd: dir, env: { ...process.env, HOME: dir, MATRIX_NO_TELEMETRY: "1" }, timeout: 10_000,
    }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
    child.stdout!.once("data", () => child.stdin!.end("seen\n"));
  });
  expect(result).toEqual({ code: 3, stdout: '{"event":"code"}\n', stderr: "Approval expired\n" });
}, 15_000);

it.each([{ options: [] }, { options: ["--pair=K7M4P9Q2"] }])("pairs the local node using $options", async ({ options }) => {
  await writeFile(join(dir, "matrix-node"), `#!/bin/sh
[ "$*" = "${["pair", ...options].join(" ")}" ] || exit 17
`, { mode: 0o755 });
  await runCommand(cli, { rawArgs: ["join", ...options] });
  expect(process.exitCode ?? 0).toBe(0);
});

it.each([
  ["ssh://operator@node.invalid"], ["--full"], ["--dry-run"], ["--pair"], ["--allow-root"],
])("rejects unsupported arguments before attempting local pairing (%s)", async (arg) => {
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  await runCommand(cli, { rawArgs: ["join", "--json", arg] });
  expect(process.exitCode).toBe(2);
  expect(JSON.parse(err.mock.calls[0][0]).error.code).toBe("invalid_arguments");
});

it("explains how to make the local executable available", async () => {
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  await runCommand(cli, { rawArgs: ["join", "--json"] });
  expect(process.exitCode).toBe(6);
  expect(JSON.parse(err.mock.calls[0][0]).error.code).toBe("node_unavailable");
});
