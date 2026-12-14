import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { MatrixMark } from "./matrix-mark";

type View<T extends string> = {
  readonly value: T;
  readonly label: string;
  readonly description: string;
  readonly icon: ReactNode;
};

type ViewSwitcherProps<T extends string> = {
  readonly views: readonly View<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly trigger: "brand" | "chip";
  readonly heading: string;
  readonly shortcut?: string;
};

const triggerClasses = {
  brand:
    "h-7 gap-1 rounded-sm px-1.5 text-body font-semibold text-foreground hover:bg-sidebar-hover data-popup-open:bg-sidebar-selected",
  chip: "h-6.5 gap-1.5 rounded-md bg-sidebar-hover px-2 text-small font-medium text-foreground hover:bg-sidebar-selected data-popup-open:bg-sidebar-selected [&_svg]:size-3.5 [&>svg:last-child]:size-3 [&>svg:last-child]:text-muted-foreground",
} as const;

const ViewSwitcher = <T extends string>({
  views,
  value,
  onValueChange,
  trigger,
  heading,
  shortcut,
}: ViewSwitcherProps<T>) => {
  const current = views.find((view) => view.value === value);
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={shortcut ? `Switch view ${shortcut}` : "Switch view"}
        className={cn(
          "flex shrink-0 items-center outline-none select-none app-no-drag focus-visible:ring-2 focus-visible:ring-ring",
          "transition-[transform,background-color] duration-(--duration-press) ease-press active:scale-[0.97]",
          triggerClasses[trigger],
        )}
      >
        {trigger === "brand" ? (
          <>
            <MatrixMark />
            <span>Matrix</span>
          </>
        ) : (
          <>
            {current?.icon}
            <span>{current?.label}</span>
            <ChevronDown aria-hidden="true" />
          </>
        )}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start" sideOffset={4} className="z-50 outline-none">
          <Menu.Popup
            className={cn(
              "flex w-85 origin-(--transform-origin) flex-col gap-0.5 rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-md outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            <Menu.Group>
              <Menu.GroupLabel className="text-caption font-medium tracking-wider text-faint-foreground uppercase">
                {heading}
              </Menu.GroupLabel>
              <Menu.RadioGroup
                value={value}
                onValueChange={(next: unknown) => {
                  const view = views.find((candidate) => candidate.value === next);
                  if (view) onValueChange(view.value);
                }}
                className="mt-0.5 flex flex-col gap-0.5"
              >
                {views.map((view) => (
                  <Menu.RadioItem
                    key={view.value}
                    value={view.value}
                    closeOnClick
                    className={cn(
                      "flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-1.75 outline-none select-none",
                      "data-checked:bg-sidebar-selected data-highlighted:not-data-checked:bg-accent",
                      "[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
                    )}
                  >
                    {view.icon}
                    <span className="flex min-w-0 flex-1 flex-col gap-px">
                      <span className="truncate text-body font-medium text-foreground">{view.label}</span>
                      <span className="truncate text-small text-muted-foreground">{view.description}</span>
                    </span>
                    <Menu.RadioItemIndicator className="text-foreground">
                      <Check className="size-3.5" aria-hidden="true" />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Group>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

export { ViewSwitcher, type View };
