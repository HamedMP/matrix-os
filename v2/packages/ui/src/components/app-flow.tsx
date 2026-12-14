import { Popover } from "@base-ui/react/popover";
import { X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { Button } from "./button";

export const AppFlow = ({
  trigger,
  title,
  icon,
  open,
  onOpenChange,
  children,
}: {
  readonly trigger: ReactElement;
  readonly title: string;
  readonly icon: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) => (
  <Popover.Root open={open} onOpenChange={onOpenChange} modal={false}>
    <Popover.Trigger render={trigger} />
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="end" sideOffset={6} collisionPadding={12} className="z-50">
        <Popover.Popup className="flex max-h-(--available-height) w-140 max-w-(--available-width) origin-(--transform-origin) flex-col gap-4 overflow-auto rounded-xl border border-border bg-popover p-6 text-body text-popover-foreground shadow-md outline-none">
          <header className="flex items-center gap-3">
            {icon}
            <Popover.Title className="min-w-0 flex-1 text-title">{title}</Popover.Title>
            <Popover.Close render={<Button variant="ghost" size="icon" aria-label="Close · Esc" title="Close · Esc" />}>
              <X />
            </Popover.Close>
          </header>
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>
);
