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
  readonly shortcut?: string;
};

type ViewSwitcherProps<T extends string> = {
  readonly views: readonly View<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly trigger: "brand" | "chip";
  readonly heading: string;
  readonly shortcut?: string;
  readonly footer?: { readonly icon: ReactNode; readonly text: string };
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
  footer,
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
              "flex w-85 origin-(--transform-origin) flex-col gap-0.5 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] outline-none",
              "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
              "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
            )}
          >
            <Menu.Group>
              <Menu.GroupLabel className="px-2.5 pt-2 pb-1 text-caption font-medium text-faint-foreground">
                {heading}
              </Menu.GroupLabel>
              <Menu.RadioGroup
                value={value}
                onValueChange={(next: unknown) => {
                  const view = views.find((candidate) => candidate.value === next);
                  if (view) onValueChange(view.value);
                }}
                className="flex flex-col gap-0.5"
              >
                {views.map((view) => (
                  <Menu.RadioItem
                    key={view.value}
                    value={view.value}
                    closeOnClick
                    className="flex cursor-default items-center gap-2.5 rounded-md px-2.5 py-2 outline-none select-none data-checked:bg-accent data-highlighted:bg-accent"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-accent text-foreground [&>svg]:size-4">
                      {view.icon}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-body font-medium text-foreground">{view.label}</span>
                      <span className="truncate text-small text-muted-foreground">{view.description}</span>
                    </span>
                    {view.shortcut === undefined ? null : (
                      <span className="text-caption text-faint-foreground">{view.shortcut}</span>
                    )}
                    <span className="grid size-3.5 shrink-0 place-items-center">
                      <Menu.RadioItemIndicator className="text-foreground">
                        <Check className="size-3.5" aria-hidden="true" />
                      </Menu.RadioItemIndicator>
                    </span>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Group>
            {footer === undefined ? null : (
              <>
                <Menu.Separator className="h-px bg-border" />
                <p className="flex items-center gap-2 px-2.5 py-2 text-caption text-muted-foreground [&>svg]:size-3 [&>svg]:shrink-0">
                  {footer.icon}
                  {footer.text}
                </p>
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

export { ViewSwitcher, type View };
