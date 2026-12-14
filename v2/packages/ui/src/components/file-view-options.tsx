import { Menu } from "@base-ui/react/menu";
import { Check } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { buttonVariants } from "./button";
import { Kbd } from "./kbd";
import { Tooltip } from "./tooltip";

type ViewOption = { readonly value: string; readonly label: string; readonly shortcut?: string };

type ViewOptionSection = {
  readonly id: string;
  readonly heading: string;
  readonly value: string;
  readonly options: readonly ViewOption[];
  readonly onValueChange: (value: string) => void;
};

type FileViewOptionsProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly sections: readonly ViewOptionSection[];
};

const FileViewOptions = ({ label, icon, sections }: FileViewOptionsProps) => (
  <Menu.Root>
    <Tooltip label={label}>
      <Menu.Trigger
        aria-label={label}
        className={cn(
          buttonVariants({ variant: "ghost", size: "icon-sm" }),
          "text-muted-foreground data-popup-open:bg-sidebar-selected data-popup-open:text-foreground",
        )}
      >
        {icon}
      </Menu.Trigger>
    </Tooltip>
    <Menu.Portal>
      <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-50 outline-none">
        <Menu.Popup
          className={cn(
            "flex max-h-(--available-height) w-60 origin-(--transform-origin) flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] outline-none",
            "transition-[opacity,scale] duration-(--duration-menu-in) ease-menu-in data-ending-style:duration-(--duration-menu-out) data-ending-style:ease-menu-out",
            "data-starting-style:scale-[0.975] data-starting-style:opacity-0 data-ending-style:scale-[0.975] data-ending-style:opacity-0",
          )}
        >
          {sections.map((section, index) => (
            <Fragment key={section.id}>
              {index > 0 ? <Menu.Separator className="mx-1.5 my-1 h-px bg-border" /> : null}
              <Menu.Group>
                <Menu.GroupLabel className="px-2 pt-1.5 pb-1 text-caption font-medium text-faint-foreground">
                  {section.heading}
                </Menu.GroupLabel>
                <Menu.RadioGroup
                  value={section.value}
                  onValueChange={(next: unknown) => {
                    const option = section.options.find((candidate) => candidate.value === next);
                    if (option) section.onValueChange(option.value);
                  }}
                  className="flex flex-col"
                >
                  {section.options.map((option) => (
                    <Menu.RadioItem
                      key={option.value}
                      value={option.value}
                      closeOnClick
                      className="flex h-7.5 cursor-default items-center gap-2 rounded-sm px-2 text-body outline-none select-none data-highlighted:bg-accent"
                    >
                      <span className="grid size-4 shrink-0 place-items-center">
                        <Menu.RadioItemIndicator className="text-foreground">
                          <Check className="size-3.5" aria-hidden="true" />
                        </Menu.RadioItemIndicator>
                      </span>
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {option.shortcut ? <Kbd className="ml-4">{option.shortcut}</Kbd> : null}
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Group>
            </Fragment>
          ))}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
);

export { FileViewOptions, type ViewOption, type ViewOptionSection };
