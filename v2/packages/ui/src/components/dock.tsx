import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { AppTile } from "./app-tile";
import { Tooltip } from "./tooltip";

type DockProps = { readonly children: ReactNode };

const Dock = ({ children }: DockProps) => (
  <nav
    aria-label="Dock"
    className="flex items-center gap-2 rounded-[18px] border border-border bg-popover px-2 pt-1.5 pb-0.75 shadow-lg"
  >
    {children}
  </nav>
);

type DockItemProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly running?: boolean;
  readonly onSelect: () => void;
};

const DockItem = ({ label, icon, running = false, onSelect }: DockItemProps) => (
  <Tooltip label={label} side="top">
    <button
      type="button"
      aria-label={running ? `${label}, open` : label}
      onClick={onSelect}
      className="flex flex-col items-center gap-0.75 rounded-lg outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="transition-transform duration-(--duration-press) ease-press in-active:scale-[0.97]">
        <AppTile size="dock" icon={icon} />
      </span>
      <span className={cn("size-1 rounded-full", running ? "bg-foreground" : "bg-transparent")} />
    </button>
  </Tooltip>
);

const DockSeparator = () => <span aria-hidden="true" className="mb-0.75 h-8 w-px self-center bg-input" />;

export { Dock, DockItem, DockSeparator };
