import { freshInstallWorld } from "@mos/client/simulated";
import { ComputerId, SessionId } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import type { LiveItem } from "../library/live";
import { rowId, scopedRows } from "../library/tab-tree";
import { withChildren } from "./child-items";

it("keeps a Matrix agent's attachable shells and processes in its Space without duplicating open panes", () => {
  const id = SessionId.parse("ses_lead");
  const shell = SessionId.parse("ses_shell");
  const server = SessionId.parse("ses_server");
  const lead: LiveItem = {
    id: "lead",
    kind: "agent",
    title: "Lead",
    computerId: ComputerId.parse("cmp_this"),
    projectId: null,
    status: "working",
    harness: "codex",
    branch: null,
    accountId: null,
    updatedAt: null,
    cwd: null,
    parentId: null,
    mark: null,
    sessionIds: [id],
    spaceIds: ["spc_review"],
    tab: undefined,
    session: undefined,
  };
  const common = { cwd: "/src", turn: 0, agent: null, process: null, name: null };
  const facts = [
    { ...common, sessionId: server, parentId: shell, title: "node", childKind: "process" as const },
    { ...common, sessionId: shell, parentId: id, title: "bash", childKind: "shell" as const },
  ];
  const render = (items: LiveItem[]) =>
    withChildren(
      items,
      freshInstallWorld,
      { computers: [], loaded: true, tunnels: {}, joins: {}, live: {} },
      () => facts,
    );
  expect(render([lead]).map((item) => [item.title, item.depth, item.spaceIds])).toEqual([
    ["Lead", 0, ["spc_review"]],
    ["bash", 1, ["spc_review"]],
    ["node", 2, ["spc_review"]],
  ]);
  const removed = SessionId.parse("ses_removed");
  const saved = { ...lead, id: "removed", sessionIds: [removed], parentId: id, spaceIds: [] };
  expect(render([lead, saved]).find((item) => item.id === "removed")?.spaceIds).toEqual([]);

  const mounted = { ...lead, id: "mounted", sessionIds: [shell], title: "Mounted" };
  const ordered = render([mounted, lead]);
  expect(ordered.map((item) => item.title)).toEqual(["Lead", "Mounted", "node"]);
  const visible = (fold: LiveItem) =>
    scopedRows(freshInstallWorld, { kind: "all" }, ordered, new Set([rowId(fold)])).map((row) => [
      row.item.title,
      row.depth,
      row.children,
    ]);
  expect(visible(lead)).toEqual([["Lead", 0, 1]]);
  expect(visible(mounted)).toEqual([
    ["Lead", 0, 1],
    ["Mounted", 1, 1],
  ]);
});
