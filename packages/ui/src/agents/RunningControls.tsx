import { ChevronDown } from "lucide-react";
import { Button } from "../Button.js";
import { Menu } from "../studio/shell/Menu.js";
import type { ComputerInboxState } from "./inbox-model.js";

export type RunningGrouping = "Status" | "Machine" | "Project";

export function RunningControls({ computers, computerId, grouping, onComputer, onGrouping }: {
  computers: readonly ComputerInboxState[];
  computerId: string | null;
  grouping: RunningGrouping;
  onComputer(id: string | null): void;
  onGrouping(grouping: RunningGrouping): void;
}) {
  const selected = computers.find((computer) => computer.computerId === computerId);
  return <div className="ml-auto flex flex-wrap items-center gap-2">
    <div role="group" aria-label="Group agents by" className="flex items-center rounded-md p-0.5"
      style={{ background: "var(--studio-surface-sunken, var(--muted))" }}>
      {(["Status", "Machine", "Project"] as const).map((mode) =>
        <Button key={mode} tone="studio" size="sm" variant={grouping === mode ? "outline" : "ghost"}
          aria-pressed={grouping === mode} onClick={() => onGrouping(mode)}>{mode}</Button>)}
    </div>
    <Menu label="Filter by computer" align="end" trigger={<Button tone="studio" size="sm" variant="outline">
      {selected?.name ?? "All computers"} <ChevronDown aria-hidden size={14} /></Button>}
      sections={[{ id: "computers", items: [
        { id: "all", label: "All computers", onSelect: () => onComputer(null) },
        ...computers.map((computer) => ({ id: "computer:" + computer.computerId, label: computer.name,
          onSelect: () => onComputer(computer.computerId) })),
      ] }]} />
  </div>;
}
