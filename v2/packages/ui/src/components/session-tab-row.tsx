import { Pin, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";

type SessionTabRowProps = {
  readonly icon: ReactNode;
  readonly label: string;
  readonly detail?: ReactNode;
  readonly meta?: ReactNode;
  readonly selected: boolean;
  readonly pinned?: boolean;
  readonly numberHint?: string;
  readonly closeHint?: string;
  readonly onSelect: () => void;
  /** Leave out for a saved session that is not open: the row then has no close button. */
  readonly onClose?: () => void;
  readonly closeLabel?: string;
  readonly onRename?: (name: string) => void;
  readonly renameLabel?: string;
  readonly nested?: boolean;
  readonly children?: ReactNode;
};

const RenameInput = ({
  value,
  label,
  onDone,
}: {
  value: string;
  label: string;
  onDone: (next: string | null) => void;
}) => {
  const [draft, setDraft] = useState(value);
  return (
    <input
      aria-label={label}
      value={draft}
      maxLength={120}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => onDone(draft)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") onDone(draft);
        else if (event.key === "Escape") onDone(null);
      }}
      className="min-w-0 flex-1 rounded-sm bg-background px-1 text-body text-foreground outline-none ring-2 ring-ring/40"
    />
  );
};

const SessionTabRow = ({
  icon,
  label,
  detail,
  meta,
  selected,
  pinned = false,
  numberHint,
  closeHint,
  onSelect,
  onClose,
  closeLabel,
  onRename,
  renameLabel = `Rename ${label}`,
  nested = false,
  children,
}: SessionTabRowProps) => {
  const [renaming, setRenaming] = useState(false);
  const finish = (next: string | null) => {
    setRenaming(false);
    const name = next?.trim();
    if (name && name !== label) onRename?.(name);
  };
  return (
    <div className="flex flex-col">
      <div
        className={cn("group/row relative flex min-h-row items-center", nested && "ml-2.5 border-l border-border pl-2")}
      >
        <div
          role="button"
          tabIndex={0}
          aria-current={selected ? "page" : undefined}
          title={numberHint ? `${label}  ${numberHint}` : label}
          onClick={onSelect}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onSelect();
            } else if (event.key === "F2" && onRename) setRenaming(true);
          }}
          onDoubleClick={() => {
            if (onRename) setRenaming(true);
          }}
          className={cn(
            "relative flex min-h-row min-w-0 flex-1 cursor-default items-center gap-1.75 rounded-sm px-2 py-1 text-left text-body text-foreground outline-none select-none hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-ring [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
            selected && "bg-sidebar-selected hover:bg-sidebar-selected",
          )}
        >
          {pinned ? <Pin aria-label="Pinned" className="size-3" /> : null}
          <span className="flex size-4.25 shrink-0 items-center justify-center [&_svg]:size-3.75">{icon}</span>
          <span className="flex min-w-0 flex-1 flex-col">
            {renaming ? (
              <RenameInput value={label} label={renameLabel} onDone={finish} />
            ) : (
              <span className="truncate">{label}</span>
            )}
            {detail ? (
              <span className="flex min-w-0 items-center gap-1 truncate text-caption text-muted-foreground [&_svg]:size-2.75">
                {detail}
              </span>
            ) : null}
          </span>
          {meta ? <span className="flex shrink-0 items-center gap-1.5 hints-session:invisible">{meta}</span> : null}
          {numberHint ? (
            <Kbd
              tone="hint"
              aria-hidden="true"
              className={cn("absolute right-2 hidden hints-session:inline-flex", closeHint && "right-1")}
            >
              {numberHint.slice(-1)}
            </Kbd>
          ) : null}
        </div>
        <span className="relative grid size-7 shrink-0 place-items-center">
          {onClose ? (
            <button
              type="button"
              aria-label={closeLabel}
              title={closeHint ? `${closeLabel} · ${closeHint}` : closeLabel}
              onClick={onClose}
              className={cn(
                "grid size-7 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-sidebar-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                closeHint && "hints-session:invisible",
              )}
            >
              <X className="size-3.5" />
            </button>
          ) : null}
          {closeHint ? (
            <Kbd tone="hint" className="absolute right-0 hidden hints-session:inline-flex">
              {closeHint}
            </Kbd>
          ) : null}
        </span>
      </div>
      {children}
    </div>
  );
};

export { SessionTabRow };
