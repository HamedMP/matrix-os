import { X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";

type PlaceTabProps = {
  readonly icon: ReactNode;
  readonly label: string;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onClose?: () => void;
  readonly hint?: string;
};

const PlaceTab = ({ icon, label, active, onSelect, onClose, hint }: PlaceTabProps) => (
  <div
    role="tab"
    aria-selected={active}
    className={cn(
      "group/tab flex h-tab w-40 items-center gap-2 rounded-md border px-2.5 text-body select-none",
      active ? "border-border bg-card text-foreground" : "border-transparent text-muted-foreground hover:bg-accent",
    )}
  >
    <button
      type="button"
      onClick={onSelect}
      className="flex min-w-0 flex-1 items-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
    {hint === undefined ? null : (
      <span className="hidden hints-place:contents">
        <Kbd>{hint}</Kbd>
      </span>
    )}
    {onClose === undefined ? null : (
      <button
        type="button"
        aria-label={`Close ${label}`}
        onClick={onClose}
        className="relative grid size-4 place-items-center rounded-sm text-faint-foreground outline-none before:absolute before:-inset-1.5 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring hints-place:hidden"
      >
        <X className="size-3.5" />
      </button>
    )}
  </div>
);

export { PlaceTab };
