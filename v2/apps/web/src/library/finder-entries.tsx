import { sessionsIn, type WorldSnapshot } from "@mos/client";
import type { TerminalFacts } from "@mos/contracts";
import { HarnessIcon, harnessNames } from "@mos/ui/components/harness-icon";
import type { Status } from "@mos/ui/components/status";
import type { useRouter } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

import { showChat } from "../chat/open";
import { chatTabs } from "../chat/tabs";
import { goToPlace } from "../keyboard/navigation";
import type { Place } from "../keyboard/places";
import { computerIcon, computerMeta } from "../labels";
import { thisComputer, workspaceKeyOf } from "../terminal/actions";
import { projectAt } from "../terminal/breadcrumb";
import { factsFor, paneCwd, paneName } from "../terminal/facts";
import { paneStatus, SessionMark, sessionKind } from "../terminal/marks";
import { openSessionTab } from "../terminal/session-tabs";
import { focusPane, workspaceOf, type Pane } from "../terminal/store";
import { panesOf } from "../terminal/tree";
import { libraryIcon } from "./icons";

type Router = ReturnType<typeof useRouter>;

export type FinderGroup = "sessions" | "computers" | "projects" | "spaces";

export type FinderEntry = {
  readonly key: string;
  readonly group: FinderGroup;
  readonly icon: ReactNode;
  readonly label: string;
  readonly detail: string;
  readonly status?: Status;
  readonly words: string;
  readonly open: () => void;
};

const statusWords: Readonly<Record<Status, string>> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
};

const terminalEntries = (world: WorldSnapshot, facts: readonly TerminalFacts[], router: Router): FinderEntry[] => {
  const computer = thisComputer(world);
  if (!computer) return [];
  const key = workspaceKeyOf(computer.id);
  const workspace = workspaceOf(key);
  const entry = (pane: Pane, open: () => void): FinderEntry => {
    const paneFacts = factsFor(facts, pane.sessionId);
    const project = projectAt(world, computer, paneCwd(pane, paneFacts));
    const status = paneStatus(paneFacts);
    const kind = sessionKind(paneFacts);
    const detail = [project?.name, computer.name, kind].filter(Boolean).join(" · ");
    const label = paneName(pane, paneFacts);
    return {
      key: pane.id,
      group: "sessions",
      icon: <SessionMark facts={paneFacts} />,
      label,
      detail,
      status,
      words: [label, detail, paneCwd(pane, paneFacts), statusWords[status]].join(" "),
      open,
    };
  };
  return workspace.tabs.flatMap((tab) =>
    panesOf(tab.tree).flatMap((paneId) => {
      const pane = workspace.panes[paneId];
      return pane
        ? [
            entry(pane, () => {
              focusPane(key, paneId);
              openSessionTab(router, { kind: "terminal", key, tabId: tab.id, computerId: computer.id });
            }),
          ]
        : [];
    }),
  );
};

const chatEntries = (world: WorldSnapshot, router: Router): FinderEntry[] =>
  chatTabs()
    .filter((tab) => tab.open || tab.sessionId)
    .map((tab) => {
      const computer = world.computers.find((candidate) => candidate.id === tab.computerId);
      const project = world.projects.find((candidate) => candidate.id === tab.projectId);
      const detail = [project?.name, computer?.name, tab.harness ? harnessNames[tab.harness] : "Chat"]
        .filter(Boolean)
        .join(" · ");
      return {
        key: tab.id,
        group: "sessions",
        icon: tab.harness ? <HarnessIcon harness={tab.harness} /> : <MessageSquare />,
        label: tab.title,
        detail,
        status: tab.status,
        words: [tab.title, detail, statusWords[tab.status]].join(" "),
        open: () => void showChat(router, tab.id),
      };
    });

const placeEntries = (world: WorldSnapshot, router: Router): FinderEntry[] => {
  const go = (place: Place) => () => void goToPlace(router, place);
  return [
    ...world.computers.map((computer) => ({
      key: computer.id,
      group: "computers" as const,
      icon: computerIcon(computer),
      label: computer.name,
      detail: computerMeta(computer),
      words: `${computer.name} computer`,
      open: go({ kind: "computer", computerId: computer.id }),
    })),
    ...world.projects.map((project) => ({
      key: project.id,
      group: "projects" as const,
      icon: libraryIcon(project),
      label: project.name,
      detail: `Project · ${sessionsIn(world, project).length} sessions`,
      words: [project.name, "project", ...project.locations.map((location) => location.path)].join(" "),
      open: go({ kind: "project", projectId: project.id }),
    })),
    ...world.spaces.map((space) => ({
      key: space.id,
      group: "spaces" as const,
      icon: libraryIcon(space),
      label: space.name,
      detail: "Space",
      words: `${space.name} space`,
      open: go({ kind: "space", spaceId: space.id }),
    })),
  ];
};

export const finderEntries = (world: WorldSnapshot, facts: readonly TerminalFacts[], router: Router) => [
  ...terminalEntries(world, facts, router),
  ...chatEntries(world, router),
  ...placeEntries(world, router),
];

export const statusWord = (status: Status) => statusWords[status];

export const matchesAll = (entry: FinderEntry, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => entry.words.toLowerCase().includes(word));
