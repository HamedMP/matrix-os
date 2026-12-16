// @vitest-environment jsdom
// Fault caught: the kernel resolved the skill path when the module loaded, so
// any browser-like bundle or test that imports @matrix-os/kernel threw
// "The URL must be of scheme file" before running anything.
import { describe, expect, it } from "vitest";

describe("blackboard skill path", () => {
  it("lets the kernel load where module URLs are not file URLs", async () => {
    const prompt = await import("../../../packages/kernel/src/tools/blackboard-prompt.js");
    expect(prompt.blackboardSkillPath("http://localhost/packages/kernel/src/tools/blackboard-prompt.ts")).toBeNull();
    expect(await prompt.loadBlackboardSkill(null)).toBeNull();
  });
});
