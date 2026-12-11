// Detects (composable UI): agents missing how to change the UI because ~/matrix.md is stale or
// incomplete (a schema key or CLI verb not documented), the owner's own notes overwritten, and
// a symlinked guide path written through.
import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UI_CONFIG_SURFACES, UiConfigSchemas } from "../../packages/contracts/src/studio/ui-config.js";
import { SidebarUiConfigV2Schema } from "../../packages/contracts/src/studio/ui-config-sidebar-v2.js";
import { uiCommand } from "../../packages/sync-client/src/cli/commands/ui.js";
import { renderMatrixAgentGuide, writeMatrixAgentGuide } from "../../packages/gateway/src/agent-guide/matrix-md.js";

const homes: string[] = [];
afterEach(async () => { for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });
const home = async () => { const dir = await mkdtemp(join(tmpdir(), "matrix-agent-guide-")); homes.push(dir); return dir; };

describe("~/matrix.md", () => {
  it("documents every ui-config surface, every key of each and every matrix ui verb", () => {
    const guide = renderMatrixAgentGuide();
    for (const surface of UI_CONFIG_SURFACES) {
      expect(guide).toContain(`\`${surface}\``);
      const schema = surface === "sidebar" ? SidebarUiConfigV2Schema : UiConfigSchemas[surface];
      for (const key of Object.keys(schema.shape)) {
        if (key === "version" || key === "revision") continue;
        expect(guide, `${surface}.${key}`).toContain(`\`${key}\``);
      }
    }
    for (const verb of Object.keys(uiCommand.subCommands as object)) expect(guide, verb).toContain(`matrix ui ${verb}`);
    expect(guide).toContain("--sidebar-config-version 2");
    expect(guide).toContain("matrix.local.md");
  });

  it("is rewritten on every start, while matrix.local.md is created once and never overwritten", async () => {
    const dir = await home();
    await writeFile(join(dir, "matrix.md"), "old guide");
    await writeMatrixAgentGuide(dir);
    expect(await readFile(join(dir, "matrix.md"), "utf8")).toBe(renderMatrixAgentGuide());
    const local = await readFile(join(dir, "matrix.local.md"), "utf8");
    expect(local.length).toBeGreaterThan(0);
    await writeFile(join(dir, "matrix.local.md"), "my notes");
    await writeMatrixAgentGuide(dir);
    expect(await readFile(join(dir, "matrix.local.md"), "utf8")).toBe("my notes");
  });

  it("never writes through a symlink at the guide path", async () => {
    const dir = await home();
    const target = join(dir, "elsewhere.txt");
    await writeFile(target, "keep");
    await symlink(target, join(dir, "matrix.md"));
    await writeMatrixAgentGuide(dir);
    expect(await readFile(target, "utf8")).toBe("keep");
    expect((await lstat(join(dir, "matrix.md"))).isSymbolicLink()).toBe(false);
  });
});

describe("matrix-ui skill", () => {
  it("names every matrix ui verb and every surface, and points at ~/matrix.md", async () => {
    const skill = await readFile(new URL("../../skills/matrix/matrix-ui/SKILL.md", import.meta.url), "utf8");
    for (const verb of Object.keys(uiCommand.subCommands as object)) expect(skill, verb).toContain(`matrix ui ${verb}`);
    for (const surface of UI_CONFIG_SURFACES) expect(skill).toContain(`\`${surface}\``);
    expect(skill).toContain("--sidebar-config-version 2");
    expect(skill).toContain("~/matrix.md");
  });
});
