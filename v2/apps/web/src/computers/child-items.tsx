import type { ComputersState, WorldSnapshot } from "@mos/client";
import type { SessionId, TerminalFacts } from "@mos/contracts";
import { Cpu } from "lucide-react";

import type { LiveItem } from "../library/live";
import { paneAgent } from "../terminal/facts";
import { SessionMark } from "../terminal/marks";
import { orderedTree, type Lineage } from "./live-model";

type Child = TerminalFacts & Lineage;

const childItem = (parent: LiveItem, fact: Child): LiveItem => {
  const agent = paneAgent(fact);
  const title = fact.name || fact.title || fact.process?.name || "Terminal";
  return {
    id: `session:${fact.sessionId}`,
    title,
    computerId: parent.computerId,
    projectId: parent.projectId,
    branch: parent.branch,
    accountId: null,
    updatedAt: null,
    cwd: fact.cwd,
    spaceIds: parent.spaceIds,
    kind: fact.agent ? "agent" : "terminal",
    harness: agent?.harness,
    mark: <SessionMark facts={fact} />,
    status: fact.agent?.state ?? "idle",
    sessionIds: [fact.sessionId],
    parentId: fact.parentId ?? null,
    childKind: fact.childKind ?? (fact.agent ? "agent" : "shell"),
    turn: fact.turn,
    tab: undefined,
    session: undefined,
  };
};

export const withChildren = (
  items: readonly LiveItem[],
  world: WorldSnapshot,
  remote: ComputersState,
  factsOf: (id: string) => readonly Child[],
): readonly LiveItem[] => {
  const bySession = new Map(items.flatMap((item) => item.sessionIds.map((id) => [id, item] as const)));
  const children = new Map<SessionId, Child[]>();
  const known = new Map<SessionId, Child>();
  const owner = new Map<SessionId, string>();
  for (const computer of world.computers) {
    for (const fact of factsOf(computer.id)) {
      if (!fact.parentId || fact.sessionId.startsWith("ses_live-")) continue;
      owner.set(fact.sessionId, computer.id);
      known.set(fact.sessionId, fact);
      const group = children.get(fact.parentId) ?? [];
      group.push(fact);
      children.set(fact.parentId, group);
    }
  }
  const combined = items.map((item) => {
    const child = item.sessionIds.flatMap((id) => known.get(id) ?? [])[0];
    if (!child?.parentId || owner.get(child.sessionId) !== item.computerId) return item;
    return {
      ...item,
      parentId: child.parentId,
      childKind: child.childKind ?? (child.agent ? "agent" : "shell"),
      turn: child.turn,
    };
  });
  for (const parent of combined) {
    for (const id of parent.sessionIds)
      for (const fact of children.get(id) ?? []) {
        if (owner.get(fact.sessionId) !== parent.computerId || bySession.has(fact.sessionId)) continue;
        const child = childItem(parent, fact);
        bySession.set(fact.sessionId, child);
        combined.push(child);
      }
  }
  return orderedTree(combined, remote).map((item) =>
    item.childKind === "process" ? { ...item, mark: <Cpu aria-label="Process" /> } : item,
  );
};
