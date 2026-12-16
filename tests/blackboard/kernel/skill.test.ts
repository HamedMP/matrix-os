// Spec 2797 → Kernel generation pipeline (T066). Faults caught: compose turns
// that run without the `matrix-blackboard` skill (or with the skill's
// frontmatter as instructions); a skill that drifts from the rules the
// validator and chart chooser enforce; a compose prompt that grows past the 7K
// token budget; and a missing skill file that breaks compose instead of
// falling back to the short built-in instructions.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { TASTE_RULES } from "@matrix-os/contracts/blackboard";
import { estimateTokens } from "../../../packages/kernel/src/prompt.js";
import {
  BLACKBOARD_SKILL_PATH,
  COMPOSE_SYSTEM_PROMPT,
  composeSystemPrompt,
  loadBlackboardSkill,
} from "../../../packages/kernel/src/tools/blackboard-prompt.js";
import { startBlackboard } from "../../../packages/gateway/src/blackboard/startup.js";
import type { ComposeRunInput } from "../../../packages/gateway/src/blackboard/compose.js";
import { snapshot, until } from "../gateway/compose-harness.js";

const ROOT = join(__dirname, "../../..");
const CHART_BLOCKS = ["chart.line", "chart.area", "chart.bar", "chart.donut", "chart.rank", "chart.stacked", "chart.bullet", "chart.heatmap", "chart.scatter", "chart.funnel", "stat.trend", "chart.spark"];

describe("matrix-blackboard skill", () => {
  it("lives at skills/matrix-blackboard and loads without its frontmatter", async () => {
    expect(BLACKBOARD_SKILL_PATH).toBe(join(ROOT, "skills/matrix-blackboard/SKILL.md"));
    const file = await readFile(BLACKBOARD_SKILL_PATH, "utf8");
    expect(file).toMatch(/^---\nname: matrix-blackboard\n/);
    const skill = (await loadBlackboardSkill())!;
    expect(skill.startsWith("# ")).toBe(true);
    expect(skill).not.toContain("name: matrix-blackboard");
  });

  it("covers planning, the change ladder, hard and taste rules with overrides, chart choice and examples", async () => {
    const skill = (await loadBlackboardSkill())!;
    for (const heading of ["## Plan", "## The change ladder", "## Hard rules", "## Taste rules", "## Chart choice", "## Untrusted data", "## Examples"]) {
      expect(skill).toContain(heading);
    }
    for (const rung of ["Tune", "Compose", "Make a block", "Fork"]) expect(skill).toContain(rung);
    for (const rule of TASTE_RULES) expect(skill).toContain(`\`${rule}\``);
    for (const block of CHART_BLOCKS) expect(skill).toContain(`\`${block}\``);
    expect(skill).toContain("\"override\"");
    expect(skill).toContain("Turn id");
  });

  it("keeps the compose prompt under 7K tokens", async () => {
    const prompt = composeSystemPrompt(await loadBlackboardSkill());
    expect(prompt.startsWith(COMPOSE_SYSTEM_PROMPT)).toBe(true);
    expect(estimateTokens(prompt)).toBeLessThan(7_000);
  });

  it("falls back to the built-in instructions when the skill file is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await loadBlackboardSkill(join(ROOT, "skills/does-not-exist/SKILL.md"))).toBeNull();
    expect(warn).toHaveBeenCalledWith("[blackboard] compose skill unavailable:", "ENOENT");
    expect(composeSystemPrompt(null)).toBe(COMPOSE_SYSTEM_PROMPT);
    warn.mockRestore();
  });

  it("is loaded into every compose turn the gateway starts", async () => {
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    const runs: ComposeRunInput[] = [];
    const app = new Hono();
    const handle = await startBlackboard({
      app, upgradeWebSocket: (() => async () => new Response(null)) as never, kysely, homePath: "/nonexistent",
      ownerId: undefined, getUserId: () => "user_a", getPrincipal: () => ({ userId: "user_a", source: "jwt" }),
      env: { MATRIX_BLACKBOARD: "1" }, log: { warn: vi.fn(), error: vi.fn() },
      compose: {
        providers: { getSnapshot: async () => snapshot(["owner_key"]) },
        run: async (input) => {
          runs.push(input);
          return { text: "Nothing to change.", tokensIn: 1, tokensOut: 1 };
        },
      },
    });
    try {
      const response = await app.request("/api/blackboard/compose", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Show my notes" }) });
      expect(response.status).toBe(202);
      await until(() => runs.length === 1);
      expect(runs[0]!.system).toBe(composeSystemPrompt(await loadBlackboardSkill()));
      expect(runs[0]!.system).toContain("## The change ladder");
    } finally {
      await handle?.close();
      await kysely.destroy();
    }
  });
});
