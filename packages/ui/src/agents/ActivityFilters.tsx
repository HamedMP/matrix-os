import { Button } from "../Button.js";
import type { InboxRowModel } from "./inbox-model.js";

const filters = [
  { label: "All", kind: "all" }, { label: "Questions", kind: "question" },
  { label: "Permissions", kind: "approval" }, { label: "Stalled", kind: "stalled" },
  { label: "Deadlock", kind: "deadlock" },
] as const;
export type ActivityFilter = typeof filters[number]["kind"];

export function ActivityFilters({ active, rows, onChange }: {
  active: ActivityFilter; rows: readonly InboxRowModel[]; onChange(filter: ActivityFilter): void;
}) {
  return <div role="group" aria-label="Activity filters" className="flex flex-wrap gap-2 px-7 pb-4 pt-2">
    {filters.map(({ label, kind }) => {
      const selected = active === kind;
      const count = kind === "all" ? rows.length : rows.filter(row => row.item.kind === kind).length;
      return <Button key={kind} tone="studio" size="sm" variant={selected ? "primary" : "secondary"}
        className="h-[25px] rounded-full px-2.5 text-xs font-medium" aria-pressed={selected}
        onClick={() => onChange(kind)}>{label}{selected ? ` · ${count}` : ""}</Button>;
    })}
  </div>;
}

export function emptyFilterLabel(filter: ActivityFilter): string {
  const empty = { all: "No activity", question: "No questions", approval: "No permission requests",
    stalled: "No stalled agents", deadlock: "No deadlocks" };
  return empty[filter];
}
