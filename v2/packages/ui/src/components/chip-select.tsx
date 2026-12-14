import { Select as SelectPrimitive } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type ChipOption<T extends string> = {
  readonly value: T;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly hint?: string;
  readonly disabled?: boolean;
};

type ChipSelectProps<T extends string> = {
  readonly label: string;
  readonly options: readonly ChipOption<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly tone?: "filled" | "quiet";
};

const chipClass = (tone: "filled" | "quiet") =>
  cn(
    "flex h-7 max-w-44 min-w-0 items-center gap-1.5 rounded-md px-2 text-small text-muted-foreground outline-none select-none hover:bg-sidebar-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-sidebar-hover data-popup-open:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0",
    tone === "filled" ? "bg-accent" : "h-6 px-1.5",
  );

const ChipSelect = <T extends string>({
  label,
  options,
  value,
  onValueChange,
  tone = "filled",
}: ChipSelectProps<T>) => {
  const chosen = options.find((option) => option.value === value);
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next && !candidate.disabled);
        if (option) onValueChange(option.value);
      }}
    >
      <SelectPrimitive.Trigger
        aria-label={label}
        title={`${label} · ${chosen?.label ?? ""}`}
        className={chipClass(tone)}
      >
        {chosen?.icon}
        <span className="min-w-0 truncate">{chosen?.label}</span>
        <ChevronDown aria-hidden="true" className="size-3! opacity-70" />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          alignItemWithTrigger={false}
          className="z-50 outline-none"
        >
          <SelectPrimitive.Popup
            className={cn(
              "flex max-h-(--available-height) max-w-80 min-w-52 origin-(--transform-origin) flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            <div className="px-2 pt-1 pb-1.5 text-caption text-muted-foreground">{label}</div>
            <SelectPrimitive.List>
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled ?? false}
                  className="flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-disabled:opacity-50 data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                >
                  {option.icon}
                  <SelectPrimitive.ItemText className="min-w-0 truncate">{option.label}</SelectPrimitive.ItemText>
                  <span className="min-w-0 flex-1 truncate text-small text-muted-foreground">{option.hint}</span>
                  <SelectPrimitive.ItemIndicator className="flex">
                    <Check aria-hidden="true" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
};

type ContextChipProps = {
  readonly icon: ReactNode;
  readonly label: string;
  readonly title: string;
  readonly onClick?: () => void;
};

const ContextChip = ({ icon, label, title, onClick }: ContextChipProps) =>
  onClick ? (
    <button type="button" title={title} onClick={onClick} className={chipClass("quiet")}>
      {icon}
      <span className="min-w-0 truncate">{label}</span>
    </button>
  ) : (
    <span
      title={title}
      className="flex h-6 min-w-0 items-center gap-1.5 px-1.5 text-small text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );

export { ChipSelect, ContextChip, type ChipOption };
