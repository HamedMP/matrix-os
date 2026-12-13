import { describe, expect, it } from "vitest";
import { agentTopicFromTerminalTitle } from "../../packages/ui/src/studio/model/terminal-display-name";

// Hamed 2026-12-13: Herdr shows "matrix-os · Scaleway bare-metal memory…"; Matrix showed only "matrix-os". The topic
// comes from the title the agent sets. Faults caught: prompt strings, program names or addresses shown as a topic.
describe("agent topic from the terminal title", () => {
  it("keeps the agent's summary and drops leading spinner glyphs", () => {
    expect(agentTopicFromTerminalTitle("✳ Matrix Studio v2 UX polish handoff")).toBe("Matrix Studio v2 UX polish handoff");
    expect(agentTopicFromTerminalTitle("⠋ Scaleway bare-metal memory overcommit")).toBe("Scaleway bare-metal memory overcommit");
  });

  it.each(["hamed@ubuntu:~/projects", "Claude Code", "codex", "zsh", "~/projects/matrix-os", "ci/t3zk", "t3zk", "", "   "])(
    "rejects %j", (title) => {
      expect(agentTopicFromTerminalTitle(title, "ci/t3zk")).toBeUndefined();
    });
});
