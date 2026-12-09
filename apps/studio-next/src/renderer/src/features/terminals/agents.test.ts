import { describe, expect, it } from "vitest";
import { harnessStates, HARNESSES, installCommand } from "./agents";

describe("terminal harnesses", () => {
  it("keeps known harnesses in order with the computer's install state", () => {
    const states = harnessStates({ agents: [
      { id: "pi", installed: true }, { id: "claude", installState: "installed" }, { id: "codex", installState: "missing" }, { id: "mystery", installed: true },
    ] });
    expect(states.map((state) => [state.id, state.state])).toEqual([["claude", "installed"], ["codex", "missing"], ["pi", "installed"]]);
  });

  it("builds a visible install on the runtime prefix, quoted for sh", () => {
    const [shell, flag, script] = installCommand(HARNESSES.find((harness) => harness.id === "pi")!);
    expect([shell, flag]).toEqual(["sh", "-lc"]);
    expect(script).toContain('npm install -g --ignore-scripts --prefix "$MATRIX_NODE_PREFIX" @earendil-works/pi-coding-agent@1.6.0');
    expect(script!.startsWith("printf '%s\\n' '")).toBe(true);
    expect(() => installCommand(HARNESSES.find((harness) => harness.id === "hermes")!)).toThrow();
  });
});
