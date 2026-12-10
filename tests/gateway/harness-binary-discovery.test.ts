import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { discoverHarnessBinaries, validateHarnessExecutable } from "../../packages/gateway/src/ai-providers/harness-binary-discovery.js";

let home: string;

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "matrix-harness-discovery-")); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

async function executable(path: string, version: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o700 });
  return path;
}

it("finds known and configured ACP executables across PATH, the Matrix prefix and common install directories", async () => {
  const path = join(home, "login-bin");
  const nodePrefix = join(home, "matrix-node");
  await Promise.all([
    executable(join(path, "cursor-agent"), "cursor-agent 2026.12.2"),
    executable(join(nodePrefix, "bin", "kiro-cli"), "kiro-cli 1.7.2"),
    executable(join(home, ".local", "bin", "fx"), "fx 0.1.5"),
    executable(join(home, ".local", "bin", "muse"), "muse 0.2.1-beta.3"),
    executable(join(home, ".local", "bin", "my-acp"), "my-acp release unknown"),
  ]);
  const rows = await discoverHarnessBinaries({ home, path, nodePrefix, systemDirectories: [],
    acpAgents: [{ id: "local-agent", displayName: "Local agent", executable: "my-acp" }] });
  const binary = (id: string) => rows.find(row => row.id === id)?.binary;
  expect(binary("cursor")).toMatchObject({ state: "found", version: "2026.12.2", source: "path" });
  expect(binary("kiro")).toMatchObject({ state: "found", version: "1.7.2", source: "runtime" });
  expect(binary("fx")).toMatchObject({ state: "found", version: "0.1.5", source: "common" });
  expect(binary("muse")).toMatchObject({ state: "found", version: "0.2.1-beta.3", source: "common" });
  expect(binary("acp:local-agent")).toMatchObject({ state: "found", version: null });
  expect(binary("antigravity")).toEqual({ state: "not_found_on_path" });
  expect(JSON.stringify(rows)).not.toContain(home);
});

it("uses the override as one executable path and keeps a vanished override distinct from auto-discovery", async () => {
  const path = join(home, "bin");
  const override = await executable(join(home, "special tools", "custom codex; literal"), "codex 4.0.0");
  await executable(join(path, "codex"), "codex 3.0.0");
  const env = { home, path, systemDirectories: [], nodePrefix: join(home, "isolated-prefix") };
  const first = await discoverHarnessBinaries({ ...env, overrides: { codex: override } });
  expect(first.find(row => row.id === "codex")?.binary).toMatchObject({ state: "found", version: "4.0.0", source: "override" });
  await rm(override);
  const second = await discoverHarnessBinaries({ ...env, overrides: { codex: override } });
  expect(second.find(row => row.id === "codex")?.binary).toEqual({ state: "not_found_on_path" });
  const cleared = await discoverHarnessBinaries(env);
  expect(cleared.find(row => row.id === "codex")?.binary).toMatchObject({ state: "found", version: "3.0.0", source: "path" });
});

it("rejects relative, control-bearing, non-executable and writable executable paths before probing", async () => {
  const plain = join(home, "plain");
  const writable = join(home, "writable");
  await writeFile(plain, "fixture", { mode: 0o600 });
  await writeFile(writable, "fixture", { mode: 0o700 });
  const link = join(home, "link");
  await symlink(writable, link);
  await chmod(writable, 0o722);
  const exposed = await executable(join(home, "shared", "codex"), "codex 4.0.0");
  await chmod(dirname(exposed), 0o777);
  for (const invalid of ["bin/tool", "~/bad\npath", "~/plain", "~/link", exposed, home]) {
    expect(await validateHarnessExecutable(home, invalid)).toBeNull();
  }
});

it("reports an installed binary in a writable location without running it, and still finds a trusted alternative", async () => {
  const shared = join(home, "shared");
  const trusted = join(home, "trusted");
  await executable(join(shared, "opencode"), "opencode 1.0.0");
  const marker = join(home, "ran-unsafe-opencode");
  await writeFile(join(shared, "opencode"), `#!/bin/sh\n: > '${marker}'\n`, { mode: 0o700 });
  await chmod(shared, 0o775);
  const input = { home, path: shared, nodePrefix: join(home, "unused-runtime"), systemDirectories: [] };
  const blocked = await discoverHarnessBinaries(input);
  expect(blocked.find(row => row.id === "opencode")?.binary).toEqual({ state: "blocked", reason: "unsafe_location" });
  expect(blocked.find(row => row.id === "codex")?.binary).toEqual({ state: "not_found_on_path" });
  expect(JSON.stringify(blocked)).not.toContain(home);
  await executable(join(trusted, "opencode"), "opencode 2.0.0");
  const discovered = await discoverHarnessBinaries({ ...input, path: [shared, trusted].join(delimiter) });
  expect(discovered.find(row => row.id === "opencode")?.binary).toMatchObject({ state: "found", version: "2.0.0" });
  await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});

it("keeps a slow installed executable even when its version deadline expires", async () => {
  const command = join(home, "codex");
  await writeFile(command, "#!/bin/sh\nexec /bin/sleep 5\n", { mode: 0o700 });
  const before = Date.now();
  const rows = await discoverHarnessBinaries({ home, path: home, systemDirectories: [], nodePrefix: join(home, "unused-runtime") });
  expect(Date.now() - before).toBeLessThan(3_500);
  expect(rows.find(row => row.id === "codex")?.binary).toMatchObject({ state: "found", version: null });
});
