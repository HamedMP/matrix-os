import type { ComputersState, WorldSnapshot } from "@mos/client";
import type { TerminalFacts } from "@mos/contracts";
import { Cpu } from "lucide-react";

import type { LiveItem } from "../library/live";
import { paneAgent } from "../terminal/facts";
import { SessionMark } from "../terminal/marks";
import { orderedTree } from "./live-model";

type Child = TerminalFacts;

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
  const key = (computer: string, id: string) => `${computer}:${id}`;
  const seen = new Set(items.flatMap((item) => item.sessionIds.map((id) => key(item.computerId, id))));
  const children = new Map<string, Child[]>();
  const known = new Map<string, Child>();

  for (const computer of world.computers) {
    for (const fact of factsOf(computer.id)) {
      if (!fact.parentId || fact.sessionId.startsWith("ses_live-")) continue;

      known.set(key(computer.id, fact.sessionId), fact);
      const group = children.get(key(computer.id, fact.parentId)) ?? [];
      group.push(fact);
      children.set(key(computer.id, fact.parentId), group);
    }
  }
  const combined = items.map((item) => {
    const child = item.sessionIds.flatMap((id) => known.get(key(item.computerId, id)) ?? [])[0];
    if (!child?.parentId) return item;
    return {
      ...item,
      parentId: child.parentId,
      childKind: child.childKind ?? (child.agent ? "agent" : "shell"),
      turn: child.turn,
    };
  });
  for (const parent of combined) {
    for (const id of parent.sessionIds)
      for (const fact of children.get(key(parent.computerId, id)) ?? []) {
        const childKey = key(parent.computerId, fact.sessionId);
        if (seen.has(childKey)) continue;
        const child = childItem(parent, fact);
        seen.add(childKey);
        combined.push(child);
      }
  }
  const ancestors: LiveItem[] = [];
  return orderedTree(combined, remote).map((item) => {
    const depth = item.depth ?? 0;
    const parent = ancestors[depth - 1];
    const row = {
      ...item,
      ...(parent && item.sessionIds.some((id) => known.has(key(item.computerId, id)))
        ? {
            spaceIds: [...new Set([...item.spaceIds, ...parent.spaceIds])],
            projectId: item.projectId ?? parent.projectId,
          }
        : {}),
      mark: item.childKind === "process" ? <Cpu aria-label="Process" /> : item.mark,
    };
    ancestors[depth] = row;
    return row;
  });
};
