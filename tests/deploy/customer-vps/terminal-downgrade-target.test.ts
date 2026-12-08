import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { syncAgentHarnessSource } from "./helpers/sync-agent-source.js";

import { stageTerminalTargetGeneration } from "./helpers/terminal-target-generation.js";

const exec = promisify(execFile);


it.each(["pre-generation", "dormant", "no-health", "active-zellij"] as const)(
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
      if (format !== "pre-generation") await writeFile(join(target, "TERMINAL_RUNTIME_GENERATION"), generation);
      if (format === "no-health" || format === "active-zellij") {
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
