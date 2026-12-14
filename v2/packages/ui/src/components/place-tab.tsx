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
  readonly closeHint?: string;
  readonly title?: string;
  readonly status?: ReactNode;
};

const PlaceTab = ({ icon, label, active, onSelect, onClose, hint, closeHint, title, status }: PlaceTabProps) => {
  const showsClose = active && closeHint !== undefined;
  return (
    <div
      role="tab"
      aria-selected={active}
      className={cn(
        "group/tab relative flex h-7.75 max-w-54 min-w-23.5 shrink-0 items-center rounded-md pr-1.25 text-body select-none",
        active ? "bg-sidebar-hover text-foreground" : "text-muted-foreground hover:bg-accent",
        showsClose && "hints-place:min-w-34",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        title={[title ?? label, hint, showsClose ? `Close ${closeHint}` : undefined].filter(Boolean).join("  ")}
        className={cn(
          "flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pr-2 pl-2.75 outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.75 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
          showsClose && "hints-place:pr-17",
        )}
      >
        {icon}
        <span className="truncate">{label}</span>
        {status}
      </button>
      {hint === undefined ? null : (
        <Kbd
          tone="hint"
          aria-hidden="true"
          className={cn(
            "absolute top-1.5 right-1.5 hidden hints-place:inline-flex",
            showsClose && "top-1.5 right-11.5",
          )}
        >
          {hint.slice(-1)}
        </Kbd>
      )}
      {showsClose ? (
        <Kbd tone="hint" className="absolute right-1.25 hidden hints-place:inline-flex">
          {closeHint}
        </Kbd>
      ) : null}
      {onClose === undefined ? null : (
        <button
          type="button"
          aria-label={`Close ${label}`}
          title={showsClose ? `Close ${label} · ${closeHint}` : `Close ${label}`}
          onClick={onClose}
          className={cn(
            "grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-sidebar-selected hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:opacity-100",
            active ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100",
            hint !== undefined && "hints-place:invisible",
          )}
        >
          <X className="size-3.25" />
        </button>
      )}
    </div>
  );
};

export { PlaceTab };
