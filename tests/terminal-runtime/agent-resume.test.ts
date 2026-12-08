import { expect, test } from "vitest";
import { resolveAgentResume } from "../../packages/terminal-runtime/src/agent-resume.js";

test.each([
  ["claude", ["claude", "--resume", "id"]],
  ["codex", ["codex", "resume", "id"]],
  ["opencode", ["opencode", "--session", "id"]],
  ["pi", ["pi", "--session", "id"]],
  ["agy", ["agy", "--conversation", "id"]],
] as const)("relaunches an idle agent with its resume command (%s)", (agent, argv) => {
  expect(resolveAgentResume(agent, argv.join(" "))).toEqual(argv);
});

test("resumes only the conversation named by a Codex pane", () => {
  expect(resolveAgentResume("codex", "codex")).toBeUndefined();
  expect(resolveAgentResume("codex", "/bin/codex resume older")).toEqual(["codex", "resume", "older"]);
});

test.each(["claude --continue", "claude --resume", "claude --resume old --fork-session", "claude -p --resume other"])(
  "leaves an unbound or forked Claude conversation in place (%s)", (command) => {
    expect(resolveAgentResume("claude", command)).toBeUndefined();
  },
);
