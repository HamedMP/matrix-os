import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { terminalNativeOrdinaryCommand } from "../../../packages/gateway/src/terminal/native-launch.js";

// User outcome: a Codex tab reports its own Working/Done status in the Terminal sidebar.
// Fault detected: interactive Codex ran its hooks in the shared daemon, which kept another
// pane's ZELLIJ_PANE_ID, so every Codex tab stayed Idle. Releases before the daemon reject
// --no-daemon, so the launch must not pass it to them.
const run = promisify(execFile);
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

const NEW_CODEX = `#!/bin/sh
if [ "$1" = --help ]; then printf '%s\\n' "Usage: codex" "      --no-daemon"; exit 0; fi
printf '%s\\n' "$@"
`;
const OLD_CODEX = `#!/bin/sh
if [ "$1" = --help ]; then printf '%s\\n' "Usage: codex"; exit 0; fi
for arg; do [ "$arg" = --no-daemon ] && { echo "error: unexpected argument '--no-daemon' found" >&2; exit 2; }; done
printf '%s\\n' "$@"
`;

async function launchArgs(fakeCodex: string, env: Record<string, string> = {}): Promise<string[]> {
  const bin = await mkdtemp(join(tmpdir(), "codex-launch-"));
  dirs.push(bin);
  await writeFile(join(bin, "codex"), fakeCodex);
  await chmod(join(bin, "codex"), 0o700);
  const [shell, , script] = terminalNativeOrdinaryCommand({ harness: "codex" });
  // Run the script without -l so the host's login profile cannot put the real codex first.
  const { stdout } = await run(shell!, ["-c", script!], { env: { PATH: `${bin}:/usr/bin:/bin`, ...env } });
  return stdout.trim().split("\n");
}

describe("Codex terminal launch", () => {
  it("runs Codex without the shared daemon when the installed release supports it", async () => {
    await expect(launchArgs(NEW_CODEX)).resolves.toEqual(["--no-daemon", "--no-alt-screen"]);
  });

  it("keeps launching a Codex release that predates the daemon", async () => {
    await expect(launchArgs(OLD_CODEX)).resolves.toEqual(["--no-alt-screen"]);
  });

  it("lets the owner keep the shared daemon", async () => {
    await expect(launchArgs(NEW_CODEX, { MATRIX_CODEX_SHARED_DAEMON: "1" })).resolves.toEqual(["--no-alt-screen"]);
  });
});
