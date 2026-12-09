// Detects: agents that never report 7501 (no hooks, other brands) showing idle
// while they wait on a permission prompt or work (spec 2772 agent-status S4),
// using Herdr's own manifests and rule priorities.
import { describe, expect, it } from "vitest";
import { compileAgentManifests, detectAgentScreen } from "../../packages/terminal-runtime/src/agent-detection/engine.js";
import { HERDR_AGENT_MANIFESTS } from "../../packages/terminal-runtime/src/agent-detection/manifests.generated.js";

const compiled = compileAgentManifests(HERDR_AGENT_MANIFESTS);

describe("Herdr manifests compile in JavaScript", () => {
  it("compiles every rule of every vendored manifest", () => {
    expect(compiled.errors).toEqual([]);
    expect(compiled.agents.size).toBe(Object.keys(HERDR_AGENT_MANIFESTS).length);
  });
});

describe("detectAgentScreen", () => {
  it("Claude: a Bash permission prompt is a visible blocker", () => {
    const screen = [
      "⏺ I'll run the tests.",
      "",
      "────────────────────────────────────────",
      " Bash command",
      "",
      "   bun run test",
      "",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. Yes, and don't ask again for: bun run test",
      "   3. No, and tell Claude what to do differently (esc)",
      "",
      " Esc to cancel · Tab to amend · ctrl+e to explain",
    ].join("\n");
    const result = detectAgentScreen(compiled, "claude", { screen, oscTitle: "" });
    expect(result).toMatchObject({ agent: "claude", state: "blocked", visibleBlocker: true });
    expect(["bash_permission_prompt", "live_blocked_form", "generic_permission_prompt"]).toContain(result?.ruleId);
  });

  it("Claude: the OSC title spinner means working, ✳ means idle", () => {
    expect(detectAgentScreen(compiled, "claude", { screen: "", oscTitle: "⠂ Fixing CI" })).toMatchObject({ state: "working", ruleId: "osc_title_working", priority: 1100 });
    expect(detectAgentScreen(compiled, "claude", { screen: "", oscTitle: "✳ Fixing CI" })).toMatchObject({ state: "idle", ruleId: "osc_title_idle" });
  });

  it("Codex: Action Required in the title is blocked; a live timer is working", () => {
    expect(detectAgentScreen(compiled, "codex", { screen: "", oscTitle: "Action Required" })).toMatchObject({ state: "blocked", visibleBlocker: true });
    const working = ["• Running tests (12s • esc to interrupt)", ""].join("\n");
    expect(detectAgentScreen(compiled, "codex", { screen: working, oscTitle: "" })).toMatchObject({ state: "working", ruleId: "screen_working_fallback" });
  });

  it("returns null for an unknown agent or when no rule matches", () => {
    expect(detectAgentScreen(compiled, "vim", { screen: "hello", oscTitle: "" })).toBeNull();
    expect(detectAgentScreen(compiled, "claude", { screen: "plain output", oscTitle: "" })).toBeNull();
  });

  it("accepts Matrix ids for Herdr's labels (antigravity for agy)", () => {
    expect(compiled.agents.has("antigravity")).toBe(true);
    expect(compiled.agents.has("copilot")).toBe(true);
  });

  it("bounds the text it looks at", () => {
    const huge = `${"x".repeat(200_000)}\n Do you want to proceed?\n ❯ 1. Yes\n Esc to cancel`;
    const started = performance.now();
    detectAgentScreen(compiled, "claude", { screen: huge, oscTitle: "" });
    expect(performance.now() - started).toBeLessThan(500);
  });
});
