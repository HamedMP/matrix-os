import { Select as SelectPrimitive } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type Option<T extends string> = { readonly value: T; readonly label: string; readonly icon?: ReactNode };

type SelectProps<T extends string> = {
  readonly label: string;
  readonly hideLabel?: boolean;
  readonly options: readonly Option<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly variant?: "field" | "chip";
};

const OptionContent = ({ option }: { readonly option: Option<string> | undefined }) => (
  <>
    {option?.icon}
    <span className="min-w-0 truncate">{option?.label}</span>
  </>
);

const Select = <T extends string>({
  label,
  hideLabel = false,
  options,
  value,
  onValueChange,
  variant = "field",
}: SelectProps<T>) => (
  <SelectPrimitive.Root
    value={value}
    onValueChange={(next) => {
      const option = options.find((candidate) => candidate.value === next);
      if (option) onValueChange(option.value);
    }}
  >
    <div className={cn("flex min-w-0 flex-col gap-1.5", variant === "chip" && "inline-flex")}>
      <SelectPrimitive.Label className={hideLabel ? "sr-only" : "text-small font-medium text-foreground"}>
        {label}
      </SelectPrimitive.Label>
      <SelectPrimitive.Trigger
        className={`flex min-w-0 items-center gap-2 border border-input bg-card text-foreground outline-none select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground ${variant === "chip" ? "h-7 rounded-sm px-2 text-small" : "h-9 w-full rounded-md px-3 text-body"}`}
      >
        <SelectPrimitive.Value className="flex min-w-0 flex-1 items-center gap-2 text-left">
          {(selected: unknown) => <OptionContent option={options.find((option) => option.value === selected)} />}
        </SelectPrimitive.Value>
        <SelectPrimitive.Icon className="flex">
          <ChevronDown aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
    </div>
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
            "flex max-h-(--available-height) min-w-(--anchor-width) origin-(--transform-origin) flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
          )}
        >
          <SelectPrimitive.List>
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={option.value}
                className="flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-highlighted:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
              >
                {option.icon}
                <SelectPrimitive.ItemText className="min-w-0 flex-1 truncate">{option.label}</SelectPrimitive.ItemText>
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

export { Select };
