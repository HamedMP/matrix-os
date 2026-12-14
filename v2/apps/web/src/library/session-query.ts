import type { WorldSnapshot } from "@mos/client";
import type { Status } from "@mos/ui/components/status";

import { itemInScope, type LiveItem } from "./live";
import type { Scope } from "./scope";
import { sessionDetails, sessionStatus } from "./session-details";

export const sessionKinds = [
  { value: "all", label: "All" },
  { value: "agents", label: "Agents" },
  { value: "terminals", label: "Terminals" },
  { value: "chats", label: "Chats" },
] as const;

export const groups = ["Status", "Project", "Computer", "Harness", "Account", "None", "Checkout"] as const;
export const sorts = ["Recent", "A–Z", "Priority"] as const;
export type SessionGroup = (typeof groups)[number];
export type SessionSort = (typeof sorts)[number];
export type SessionKindFilter = (typeof sessionKinds)[number]["value"];
export type SessionFilter = "all" | "running" | "attention" | Status;

const statusOrder = Object.keys(sessionStatus);
const statusLabels: readonly string[] = Object.values(sessionStatus);
const priority = (status: Status) => statusOrder.indexOf(status);

const bySort: Record<SessionSort, (a: LiveItem, b: LiveItem) => number> = {
  Recent: (a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  "A–Z": (a, b) => a.title.localeCompare(b.title),
  Priority: (a, b) => priority(a.status) - priority(b.status),
};

type Query = {
  readonly scope: Scope;
  readonly text: string;
  readonly status: SessionFilter;
  readonly kind: SessionKindFilter;
  readonly group: SessionGroup;
  readonly sort: SessionSort;
};

type SessionRow = { readonly item: LiveItem; readonly detail: ReturnType<typeof sessionDetails> };

const groupLabels: Record<SessionGroup, (row: SessionRow) => string> = {
  Status: ({ item }) => sessionStatus[item.status],
  Project: ({ detail }) => detail.project,
  Computer: ({ detail }) => detail.computer?.name ?? "Unknown computer",
  Harness: ({ detail }) => detail.harness,
  Account: ({ detail }) => detail.account ?? "No AI account",
  None: () => "Sessions",
  Checkout: ({ detail, item }) => [detail.project, item.branch, detail.computerTag].filter(Boolean).join(" · "),
};

export const querySessions = (world: WorldSnapshot, items: readonly LiveItem[], query: Query) => {
  const words = query.text.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const rows = items
    .filter(
      (item) =>
        itemInScope(world, query.scope, item) &&
        (query.kind === "all" || `${item.kind}s` === query.kind) &&
        (query.status === "all" ||
          (query.status === "running" && item.status === "working") ||
          (query.status === "attention" && (item.status === "needs-you" || item.status === "failed")) ||
          item.status === query.status),
    )
    .toSorted(bySort[query.sort])
    .map((item) => ({ item, detail: sessionDetails(world, item) }))
    .filter(({ item, detail }) => {
      const search = [
        item.title,
        detail.project,
        detail.computer?.name,
        detail.harness,
        detail.account,
        item.branch,
        item.cwd,
        sessionStatus[item.status],
        ...detail.spaces.map((space) => space.name),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return words.every((word) => search.includes(word));
    });
  const grouped = Map.groupBy(rows, groupLabels[query.group]);
  const entries = [...grouped].toSorted(([a], [b]) =>
    query.group === "Status" ? statusLabels.indexOf(a) - statusLabels.indexOf(b) : a.localeCompare(b),
  );
  return { rows, groups: entries };
};
