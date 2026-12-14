import { Popover } from "@base-ui/react/popover";
import { Check, ChevronDown, Search } from "lucide-react";
import { useState } from "react";

import { cn } from "../lib/utils";
import { HarnessIcon, type Harness } from "./harness-icon";
import { SegmentedControl } from "./segmented-control";

type PickerModel = { readonly id: string; readonly name: string };

type PickerGroup = {
  readonly harness: Harness;
  readonly label: string;
  readonly models: readonly PickerModel[];
  readonly note?: string;
};

type ModelPickerProps<E extends string> = {
  readonly groups: readonly PickerGroup[];
  readonly harness: Harness;
  readonly model: PickerModel;
  readonly effort: E | null;
  readonly efforts: readonly { readonly value: E; readonly label: string }[];
  readonly onSelect: (harness: Harness, modelId: string) => void;
  readonly onEffort: (effort: E) => void;
  readonly locked?: string;
};

const popupClass = cn(
  "flex max-h-(--available-height) w-72 origin-(--transform-origin) flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
  "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
  "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
);

const ModelPicker = <E extends string>({
  groups,
  harness,
  model,
  effort,
  efforts,
  onSelect,
  onEffort,
  locked,
}: ModelPickerProps<E>) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = groups
    .map((group) => ({
      ...group,
      models: group.models.filter((candidate) => `${group.label} ${candidate.name}`.toLowerCase().includes(needle)),
    }))
    .filter((group) => group.models.length > 0 || (group.note !== undefined && !needle));
  const effortLabel = efforts.find((candidate) => candidate.value === effort)?.label;

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <Popover.Trigger
        aria-label="Choose model"
        className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2 text-body font-medium text-foreground outline-none select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent"
      >
        <HarnessIcon harness={harness} />
        <span className="truncate">{model.name}</span>
        {effortLabel ? <span className="font-normal text-muted-foreground">{effortLabel}</span> : null}
        <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={6} className="z-50 outline-none">
          <Popover.Popup className={popupClass}>
            <label className="flex h-8 items-center gap-2 rounded-sm px-2 text-muted-foreground [&_svg]:size-3.5">
              <Search aria-hidden="true" />
              <input
                type="search"
                aria-label="Search models"
                placeholder="Search models"
                value={query}
                autoFocus
                onChange={(event) => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-faint-foreground"
              />
            </label>
            {visible.length === 0 ? (
              <p className="px-2 py-1.5 text-small text-muted-foreground">No models found.</p>
            ) : null}
            {visible.map((group) => (
              <div key={group.harness} role="group" aria-label={group.label} className="flex flex-col">
                <span className="px-2 pt-1.5 pb-1 text-caption text-muted-foreground">{group.label}</span>
                {group.note ? <p className="px-2 pb-1.5 text-small text-muted-foreground">{group.note}</p> : null}
                {group.models.map((candidate) => {
                  const chosen = candidate.id === model.id && group.harness === harness;
                  const blocked = locked !== undefined && group.harness !== harness;
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      disabled={blocked}
                      title={blocked ? locked : undefined}
                      onClick={() => {
                        onSelect(group.harness, candidate.id);
                        setOpen(false);
                      }}
                      className="flex h-row items-center gap-2 rounded-sm px-2 text-left text-body outline-none select-none hover:bg-accent focus-visible:bg-accent disabled:opacity-50"
                    >
                      <HarnessIcon harness={group.harness} />
                      <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
                      {chosen ? <Check aria-hidden="true" className="size-4 text-muted-foreground" /> : null}
                    </button>
                  );
                })}
              </div>
            ))}
            {efforts.length > 0 && effort !== null ? (
              <div className="flex flex-col gap-1 border-t border-border px-1 pt-2 pb-1">
                <span className="px-1 text-caption text-muted-foreground">Effort</span>
                <SegmentedControl label="Effort" segments={efforts} value={effort} onValueChange={onEffort} />
              </div>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

export { ModelPicker, type PickerGroup, type PickerModel };
