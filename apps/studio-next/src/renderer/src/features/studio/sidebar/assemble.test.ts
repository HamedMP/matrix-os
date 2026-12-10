import { describe, expect, it } from "vitest";
import { Terminal } from "lucide-react";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { StudioComputer } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import type { TerminalFacts } from "@/features/terminals/model";
import { assembleSidebarData, type AssembleInput } from "./assemble";
import { createSpace, EMPTY_SPACES, moveToSpace } from "./spaces";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const WS_MAIN = `tws_${"a".repeat(32)}`;
const WS_PROJ = `tws_${"b".repeat(32)}`;
const tab = (n: number) => `tt_${String(n).repeat(32).slice(0, 32)}`;

const computer: StudioComputer = { slot: "primary", label: "Main computer", kind: "cloud", health: "online", meta: "", identity: { emoji: "🐇", color: "violet" } };

function facts(n: number, patch: Partial<TerminalFacts> = {}): TerminalFacts {
  const workspaceId = patch.workspaceId ?? WS_MAIN;
  return { key: `primary|${workspaceId}:${tab(n)}`, computer: "primary", workspaceId, tabId: tab(n), name: `t${n}`, cwd: "projects", state: "live", changedAt: "2026-12-10T11:59:00Z", ...patch };
}

function node(id: string, patch: Partial<AgentNode> = {}): AgentNode {
  return {
    id, computerId: null, workspaceId: WS_PROJ, tabId: tab(9), parentNodeId: null, spaceId: null, name: id, labels: {}, harness: "claude", template: null,
    placement: "tab", focus: false, lifetime: "persistent", state: "running", createdBy: "user", depth: 0, exitCode: null, agentStatus: "working",
    statusMessage: null, pinned: false, archived: false, revision: 1, createdAt: "2026-12-10T11:00:00Z", lastProgressAt: "2026-12-10T11:59:00Z", ...patch,
  } as AgentNode;
}

function input(patch: Partial<AssembleInput> = {}): AssembleInput {
  return {
    computers: [computer], facts: [], nodes: [], chats: [], splits: [], spaceNames: {}, local: EMPTY_SPACES, activeKey: null, now: NOW,
    projects: { primary: [{ id: "proj_mos", name: "matrix-os", slug: "matrix-os", cwd: "projects/matrix-os/repo", branch: "main", behind: 242 }] },
    ...patch,
  };
}

describe("assembleSidebarData", () => {
  it("one space per terminal workspace: main first, a project's workspace bound to its repo", () => {
    const data = assembleSidebarData(input({
      facts: [facts(1, { workspaceId: WS_PROJ, projectId: "proj_mos", cwd: "projects/matrix-os/repo" }), facts(2)],
      spaceNames: { [`primary:${WS_MAIN}`]: "main" },
    }));
    expect(data.spaces.map((space) => [space.name, space.repo ?? null, space.behind ?? null])).toEqual([["main", null, null], ["matrix-os", "matrix-os", 242]]);
    expect(data.items.map((entry) => entry.space)).toEqual([`primary:${WS_PROJ}`, `primary:${WS_MAIN}`]);
    expect(data.items[0]).toMatchObject({ project: "primary:proj_mos", folder: "~/projects/matrix-os/repo" });
  });

  it("a project workspace reads as its project, never its raw proj_ id; an agent with no live terminal sits in main", () => {
    const data = assembleSidebarData(input({
      facts: [facts(1, { workspaceId: WS_PROJ, projectId: "proj_mos" }), facts(2)],
      nodes: [{ node: node("orphan", { workspaceId: `tws_${"c".repeat(32)}`, tabId: tab(7) }), slot: "primary" }],
      spaceNames: { [`primary:${WS_PROJ}`]: "proj_b1b5661e-ae1f-48a8", [`primary:${WS_MAIN}`]: "main" },
    }));
    expect(data.spaces.map((space) => space.name)).toEqual(["main", "matrix-os"]);
    expect(data.items.find((entry) => entry.key === "a:primary:orphan")?.space).toBe(`primary:${WS_MAIN}`);
  });

  it("an agent with a live terminal is one row with that terminal's status; its subagent nests under it", () => {
    const live = facts(9, { workspaceId: WS_PROJ, agentStatus: "blocked" });
    const data = assembleSidebarData(input({
      facts: [live],
      nodes: [{ node: node("lead"), slot: "primary" }, { node: node("worker", { parentNodeId: "lead", tabId: tab(8), harness: "codex" }), slot: "primary" }],
    }));
    expect(data.items.map((entry) => [entry.key, entry.status, entry.parent])).toEqual([
      ["a:primary:lead", "needs-you", null],
      ["a:primary:worker", "working", "a:primary:lead"],
    ]);
    expect(data.items[1]).toMatchObject({ agent: "codex", process: "codex", kind: "agent" });
  });

  it("finds repos in terminal folders with no setup (95.15 'from repos')", () => {
    const data = assembleSidebarData(input({ facts: [facts(1, { cwd: "projects/kiki/app" })] }));
    expect(data.projects.map((project) => project.name)).toEqual(["matrix-os", "kiki"]);
    expect(data.items[0]!.project).toBe("primary:dir:kiki");
  });

  it("a chat with no project sits in its computer's main space", () => {
    const chat: SessionRow = { id: "chat:c1", computer: "primary", icon: Terminal, title: "Plan launch week", status: "working", open: () => undefined };
    const data = assembleSidebarData(input({ facts: [facts(1)], chats: [chat] }));
    expect(data.items.find((entry) => entry.key === "chat:c1")).toMatchObject({ kind: "chat", space: `primary:${WS_MAIN}`, folder: null });
  });

  it("a row moved into a local space shows there (LOCAL ONLY)", () => {
    const { doc, id } = createSpace(EMPTY_SPACES, { computer: "primary", name: "support", color: "red" }, () => "s1");
    const one = facts(1);
    const data = assembleSidebarData(input({ facts: [one], local: moveToSpace(doc, one.key, id!) }));
    expect(data.items[0]!.space).toBe("us_s1");
    expect(data.spaces.at(-1)).toMatchObject({ id: "us_s1", name: "support", local: true });
  });

  it("an open tab with two panes is a split; a pane whose terminal is an agent's names the agent row", () => {
    const one = facts(1);
    const agentTerminal = facts(9, { workspaceId: WS_PROJ });
    const data = assembleSidebarData(input({
      facts: [one, agentTerminal],
      nodes: [{ node: node("lead"), slot: "primary" }],
      splits: [{ shellTabId: "tab-1", active: true, targets: [{ computer: "primary", workspaceId: WS_MAIN, tabId: tab(1) }, { computer: "primary", workspaceId: WS_PROJ, tabId: tab(9) }] }],
    }));
    expect(data.splits).toEqual([expect.objectContaining({ key: "s:tab-1", panes: [one.key, "a:primary:lead"], selected: true, title: "t1" })]);
  });
});
