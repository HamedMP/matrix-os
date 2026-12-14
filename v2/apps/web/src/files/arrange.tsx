import type { FileEntry } from "@mos/contracts";
import { FileSection } from "@mos/ui/components/file-section";
import { FileViewOptions } from "@mos/ui/components/file-view-options";
import { ArrowUpDown } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

import type { EntryGroup, GroupKey } from "./group";
import type { SortDirection, SortKey } from "./sort";
import { arrangementFor, setGroup, setSort, useFilesPrefs, type Arrangement } from "./view-state";

const sortOptions: readonly { readonly value: SortKey; readonly label: string; readonly digit: string }[] = [
  { value: "name", label: "Name", digit: "1" },
  { value: "kind", label: "Kind", digit: "2" },
  { value: "modified", label: "Date modified", digit: "3" },
  { value: "size", label: "Size", digit: "4" },
];

const directionOptions: readonly { readonly value: SortDirection; readonly label: string; readonly arrow: string }[] = [
  { value: "ascending", label: "Ascending", arrow: "↑" },
  { value: "descending", label: "Descending", arrow: "↓" },
];

const groupOptions: readonly { readonly value: GroupKey; readonly label: string; readonly digit: string }[] = [
  { value: "none", label: "None", digit: "0" },
  { value: "kind", label: "Kind", digit: "5" },
  { value: "date", label: "Date modified", digit: "6" },
];

const chord = "⌃⌥⌘";

export const useArrangement = (folder: string): Arrangement => arrangementFor(useFilesPrefs(), folder);

const changeSort = (folder: string, current: Arrangement, key: SortKey) =>
  setSort(folder, { key, direction: current.sort.key === key ? current.sort.direction : defaultDirection(key) });

const defaultDirection = (key: SortKey): SortDirection =>
  key === "size" || key === "modified" ? "descending" : "ascending";

export const ViewOptions = ({ folder }: { readonly folder: string }) => {
  const current = useArrangement(folder);
  return (
    <FileViewOptions
      label="Sort and group ⌃⌥⌘1–6"
      icon={<ArrowUpDown />}
      sections={[
        {
          id: "sort",
          heading: "Sort by",
          value: current.sort.key,
          options: sortOptions.map((option) => ({ ...option, shortcut: `${chord}${option.digit}` })),
          onValueChange: (value) => {
            const option = sortOptions.find((candidate) => candidate.value === value);
            if (option) changeSort(folder, current, option.value);
          },
        },
        {
          id: "direction",
          heading: "Order",
          value: current.sort.direction,
          options: directionOptions.map((option) => ({ ...option, shortcut: `${chord}${option.arrow}` })),
          onValueChange: (value) => {
            const option = directionOptions.find((candidate) => candidate.value === value);
            if (option) setSort(folder, { key: current.sort.key, direction: option.value });
          },
        },
        {
          id: "group",
          heading: "Group by",
          value: current.group,
          options: groupOptions.map((option) => ({ ...option, shortcut: `${chord}${option.digit}` })),
          onValueChange: (value) => {
            const option = groupOptions.find((candidate) => candidate.value === value);
            if (option) setGroup(folder, option.value);
          },
        },
      ]}
    />
  );
};

const isChord = (event: KeyboardEvent<HTMLElement>) =>
  event.ctrlKey && event.altKey && !event.shiftKey && (event.metaKey || window.matrixDesktop?.platform !== "darwin");

export const arrangeKey = (event: KeyboardEvent<HTMLElement>, folder: string, current: Arrangement) => {
  if (!isChord(event)) return false;
  const digit = event.code.startsWith("Digit") ? event.code.slice(5) : "";
  const sort = sortOptions.find((option) => option.digit === digit);
  const group = groupOptions.find((option) => option.digit === digit);
  if (sort) changeSort(folder, current, sort.value);
  else if (group) setGroup(folder, group.value);
  else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    setSort(folder, { key: current.sort.key, direction: event.key === "ArrowUp" ? "ascending" : "descending" });
  } else return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
};

type SectionsProps = {
  readonly groups: readonly EntryGroup[];
  readonly layout: "rows" | "tiles" | "cards";
  readonly render: (entry: FileEntry) => ReactNode;
};

export const Sections = ({ groups, layout, render }: SectionsProps) =>
  groups.map((group) =>
    group.label === "" ? (
      group.entries.map(render)
    ) : (
      <FileSection key={group.id} label={group.label} count={group.entries.length} layout={layout}>
        {group.entries.map(render)}
      </FileSection>
    ),
  );

export const isGrouped = (groups: readonly EntryGroup[]) => groups.some((group) => group.label !== "");
