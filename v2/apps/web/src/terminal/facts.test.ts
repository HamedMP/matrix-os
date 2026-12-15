import { AgentLaunch } from "@mos/contracts";
import { agentId, agentNames, resumeFor } from "./agents";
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

it("shows Claude on a mirrored terminal whose facts do not report the agent", () => {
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

it("retains status for every terminal agent and maps command aliases", () => {
  for (const agentKey of AgentLaunch.shape.id.options) {
    const facts = { ...shell, agent: { harness: agentKey, state: "needs-you" as const, detail: null } };
    expect(paneAgent(facts)?.status).toBe("needs-you");
    expect(agentId(agentNames[agentKey])).toBe(agentKey);
  }
  expect(agentId("agy")).toBe("antigravity");
  expect(agentId("cursor-agent")).toBe("cursor");
});
it("only suggests resume for explicit session references", () => {
  const restore = (harness: string, ...argv: string[]) =>
    resumeFor({
      ...shell,
      process: { name: harness, argv: [harness, ...argv] },
      agent: { harness, state: "working", detail: null },
    });
  expect(restore("codex", "resume", "s1")?.reference).toBe("s1");
  expect(restore("claude-code", "--resume", "--verbose")?.reference).toBeNull();
  expect(restore("omp", "--resume=/home/test/example file")?.reference).toBe("/home/test/example file");
  expect(restore("letta", "--conversation", "default", "--agent", "a")?.reference).toBe("default:a");
});

it("uses the owning agent's conversation and ignores a different program's reference", () => {
  const facts: TerminalFacts = {
    ...shell,
    agent: { harness: "claude-code", state: "working", detail: null },
    process: { name: "claude", argv: ["claude", "--session-id", "first"] },
    resume: { id: "claude", reference: "second" },
  };
  expect(resumeFor(facts)?.reference).toBe("second");
  expect(resumeFor({ ...facts, resume: { id: "codex", reference: "unrelated" } })?.reference).toBe("first");
});
