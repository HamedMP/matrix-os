import { expect, it } from "vitest";
import { inferAgentFromCommand } from "../../packages/gateway/src/shell/registry.js";

it("recognizes the Antigravity CLI by its agy executable, including the managed-prefix path", () => {
  expect(inferAgentFromCommand("agy")).toBe("antigravity");
  expect(inferAgentFromCommand("/opt/matrix/runtime/node/bin/agy --continue")).toBe("antigravity");
  expect(inferAgentFromCommand("env TERM=xterm-256color agy")).toBe("antigravity");
  expect(inferAgentFromCommand("antigravity")).toBe("antigravity");
  expect(inferAgentFromCommand("agyx")).toBeUndefined();
});
