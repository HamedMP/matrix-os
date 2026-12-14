import { X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type SessionTabRowProps = {
  readonly icon: ReactNode;
  readonly label: string;
  readonly meta?: ReactNode;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
  readonly closeLabel: string;
};

const SessionTabRow = ({ icon, label, meta, selected, onSelect, onClose, closeLabel }: SessionTabRowProps) => (
  <div className="group/row flex h-row items-center gap-1">
    <button
      type="button"
      aria-current={selected ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        "flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 text-left text-body text-foreground outline-none select-none hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
        selected && "bg-sidebar-selected",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta}
    </button>
    <button
      type="button"
      aria-label={closeLabel}
      onClick={onClose}
      className="relative grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-1 hover:bg-sidebar-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <X className="size-3.5" />
    </button>
  </div>
);

export { SessionTabRow };
