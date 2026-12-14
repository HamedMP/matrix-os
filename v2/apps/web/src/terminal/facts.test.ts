import type { Session, TerminalFacts } from "@mos/contracts";
import { SessionId, ComputerId } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { paneAgent, withSessionAgents } from "./facts";

const id = SessionId.parse("ses_live-claude-1");
const session: Session = {
  id,
  computerId: ComputerId.parse("cmp_remote-1"),
  projectId: null,
  kind: "agent",
  title: "Public API for Matrix shell apps",
  harness: "Claude Code",
  accountId: null,
  branch: null,
  status: "working",
  updatedAt: "2026-12-14T12:00:00.000Z",
};
const shell: TerminalFacts = {
  sessionId: id,
  title: "~/projects/matrix-os",
  name: null,
  process: null,
  cwd: "/home/me/projects/matrix-os",
  agent: null,
  turn: 3,
};

it("shows Claude on a Herdr terminal whose facts do not report the agent", () => {
  const [filled] = withSessionAgents([shell], [session]);
  expect(paneAgent(filled)).toEqual({ harness: "claude-code", status: "working", detail: null });
  expect(filled?.cwd).toBe(shell.cwd);
});

it("keeps the agent the terminal reports itself", () => {
  const own: TerminalFacts = { ...shell, agent: { harness: "codex", state: "idle", detail: null } };
  expect(withSessionAgents([own], [session])[0]?.agent?.harness).toBe("codex");
});

it("adds facts for agent sessions no terminal reported yet", () => {
  expect(paneAgent(withSessionAgents([], [session]).at(0))?.harness).toBe("claude-code");
});
