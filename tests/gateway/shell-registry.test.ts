import { describe, expect, it } from "vitest";
import { inferAgentFromCommand } from "../../packages/gateway/src/shell/registry.js";

describe("inferAgentFromCommand", () => {
  it.each([
    ["claude --resume", "claude"],
    ["env FOO=bar codex --full-auto", "codex"],
    ["/usr/bin/env --ignore-environment FOO=bar codex --full-auto", "codex"],
    [
      "/opt/matrix/runtime/node/bin/node /opt/matrix/runtime/node/lib/node_modules/@openai/codex/bin/codex.js --full-auto",
      "codex",
    ],
    ["/opt/matrix/runtime/node/bin/node /opt/matrix/runtime/node/bin/codex", "codex"],
    ["opencode .", "opencode"],
    ["pi", "pi"],
  ] as const)("infers %s as a recognized agent launch", (cmd, expectedAgent) => {
    expect(inferAgentFromCommand(cmd)).toBe(expectedAgent);
  });

  it("does not skip arbitrary leading command flags when inferring an agent", () => {
    expect(inferAgentFromCommand("--unsafe codex")).toBeUndefined();
  });

  it.each([
    "claude-helper",
    "my-codex-wrapper",
    "bash -lc claude",
    "env -S 'codex --full-auto'",
    "node codex.js",
    "node /tmp/my-codex-wrapper.js",
    "node /tmp/lib/node_modules/@openai/codex/bin/not-codex.js",
    "node /tmp/lib/node_modules/@openai/codex/bin/codex.js",
  ])("does not infer agents from substrings or unsupported wrappers: %s", (command) => {
    expect(inferAgentFromCommand(command)).toBeUndefined();
  });
});
