import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { syncAgentHarnessSource } from "./helpers/sync-agent-source.js";
import { stageTerminalTargetGeneration } from "./helpers/terminal-target-generation.js";

const exec = promisify(execFile);

it.each(["pre-generation", "dormant", "no-health", "non-executable", "missing-generation", "missing-app", "empty-legacy-target", "active-zellij"] as const)(
  "checks a %s target before converting generation-owned sessions", async (format) => {
    const root = await mkdtemp(join(tmpdir(), "mx-terminal-target-"));
    try {
      const target = join(root, "target");
      const home = join(root, "home");
      for (const dir of ["app", "bin", "home/system/terminal-runtimes", "target/packages/terminal-runtime/src"]) {
        await mkdir(join(root, dir), { recursive: true });
      }
      const generation = await stageTerminalTargetGeneration(root, join(root, "terminal-runtime/generations"));
      // The Zellij-only source owns a generation descriptor even if its workspace index is missing.
      await writeFile(join(home, "system/terminal-runtimes/fixture.json"), JSON.stringify({ generation: generation.trim() }));
      await writeFile(join(root, "app/TERMINAL_RUNTIME_GENERATION"), generation);
      if (format === "empty-legacy-target") {
        await rm(join(home, "system/terminal-runtimes"), { recursive: true });
        await writeFile(join(root, "app/TERMINAL_USER_SYSTEMD_ENABLED"), "1\n");
      }
      if (format === "missing-app") await rm(join(root, "app"), { recursive: true });
      if (format === "missing-generation" || format === "missing-app") {
        await rm(join(root, "terminal-runtime/generations", generation.trim(), "GENERATION"));
      }
      if (format !== "pre-generation" && format !== "empty-legacy-target") await writeFile(join(target, "TERMINAL_RUNTIME_GENERATION"), generation);
      if (format === "non-executable") await chmod(join(root, "terminal-runtime/generations", generation.trim(), "zellij"), 0o644);
      if (!["pre-generation", "empty-legacy-target", "dormant"].includes(format)) {
        await writeFile(join(target, "TERMINAL_USER_SYSTEMD_ENABLED"), "1\n");
      }
      if (format === "no-health") {
        await writeFile(join(target, "packages/terminal-runtime/src/herdr-core-adapter.ts"), "");
        await writeFile(join(target, "packages/terminal-runtime/src/service.ts"), "// early service has no A5 CLI commands\n");
      }
      const script = join(root, "check.sh");
      await writeFile(script, syncAgentHarnessSource() + `
if admit_terminal_engine_downgrade "$TEST_ROOT/target"; then echo ADMITTED; else echo REFUSED; fi
`);
      const { stdout } = await exec("bash", [script], { env: { ...process.env, TEST_ROOT: root, MATRIX_HOME: home } });
      expect(stdout.trim().split("\n").at(-1)).toBe(format === "active-zellij" ? "ADMITTED" : "REFUSED");
    } finally { await rm(root, { recursive: true, force: true }); }
  },
);

it.each([
  ["restart", "terminal_rollback_blocked", true],
  ["older-channel-poll", "terminal_rollback_blocked", true],
  ["older-channel-poll", "checksum_mismatch", false],
] as const)("reconciles %s with a prior %s error", async (action, code, retained) => {
  const root = await mkdtemp(join(tmpdir(), "mx-terminal-refusal-"));
  try {
    for (const dir of ["app", "staging/update-transaction"]) await mkdir(join(root, dir), { recursive: true });
    const refused = JSON.stringify({ code, version: "v2026.12.08-1" });
    const marker = join(root, "app/.update-error.json");
    await writeFile(marker, refused);
    const available = join(root, "app/.update-available.json");
    await writeFile(available, JSON.stringify({ version: "v2026.12.08-1" }));
    await writeFile(join(root, "app/BUNDLE_VERSION"), "v2026.12.08-2\n");
    await writeFile(join(root, "staging/update-transaction/support-helper.present"), "");
    await writeFile(join(root, "staging/update-transaction/state"), "mutating\n");
    await writeFile(join(root, "staging/update-transaction/candidate-version"), "v2026.12.08-2\n");
    await writeFile(join(root, "release.json"), '{"version":"v2026.12.08-2"}');
    await writeFile(join(root, "staging/update-phase"), "extract\n");
    const script = join(root, "refusal.sh");
    await writeFile(script, syncAgentHarnessSource() + `
sudo() { return 1; } # no funded host config in this fixture
curl() { echo '{"version":"v2026.12.08-1"}'; }
manifest_url() { echo fixture; }
running_gateway_version() { cat "$VERSION_FILE"; }
` + (action === "restart" ? "recover_interrupted_update" : "check_for_update"));
    await exec("bash", [script], { env: { ...process.env, TEST_ROOT: root } });
    if (retained) expect(await readFile(marker, "utf8")).toBe(refused);
    else await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
    if (action === "older-channel-poll") await expect(readFile(available)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});
