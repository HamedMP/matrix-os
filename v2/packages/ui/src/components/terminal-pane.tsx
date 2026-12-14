import { Columns2, Maximize2, Minimize2, Rows2, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "../lib/utils";
import { IconButton } from "./icon-button";

type TerminalPaneProps = {
  readonly title: string;
  readonly detail?: string;
  readonly state: ReactNode;
  readonly leading: ReactNode;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly canSplit: boolean;
  readonly onSplitRight: () => void;
  readonly onSplitDown: () => void;
  readonly onZoom: () => void;
  readonly onClose: () => void;
  readonly onRename?: (name: string) => void;
  readonly onPointerDown?: () => void;
  readonly children: ReactNode;
};

const TitleEditor = ({ value, onDone }: { value: string; onDone: (next: string | null) => void }) => {
  const [draft, setDraft] = useState(value);
  return (
    <input
      aria-label={`Rename ${value}`}
      value={draft}
      maxLength={120}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => onDone(draft)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") onDone(draft);
        else if (event.key === "Escape") onDone(null);
      }}
      className="field-sizing-content min-w-24 rounded-sm bg-background px-1 font-mono text-mono font-medium text-foreground outline-none ring-2 ring-ring/40"
    />
  );
};

const TerminalPane = ({
  title,
  detail,
  state,
  leading,
  focused,
  zoomed,
  canSplit,
  onSplitRight,
  onSplitDown,
  onZoom,
  onClose,
  onRename,
  onPointerDown,
  children,
}: TerminalPaneProps) => {
  const [renaming, setRenaming] = useState(false);
  const finish = (next: string | null) => {
    setRenaming(false);
    const name = next?.trim();
    if (name && name !== title) onRename?.(name);
  };
  return (
    <section
      aria-label={title}
      data-focused={focused ? "" : undefined}
      onPointerDownCapture={onPointerDown}
      className={cn(
        "group/pane flex size-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border bg-background",
        focused ? "border-ring" : "border-border",
      )}
    >
      <header className="flex h-8.75 shrink-0 items-center gap-1.75 border-b border-border pr-1.25 pl-3 select-none">
        {state}
        <span className="flex size-4.25 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.75">
          {leading}
        </span>
        {renaming ? (
          <TitleEditor value={title} onDone={finish} />
        ) : (
          <span
            title={onRename ? `${title} · double-click to rename` : title}
            onDoubleClick={() => {
              if (onRename) setRenaming(true);
            }}
            className="shrink truncate font-mono text-mono font-medium text-foreground"
          >
            {title}
          </span>
        )}
        {detail ? (
          <span title={detail} className="min-w-0 shrink-3 truncate font-mono text-mono text-muted-foreground">
            {detail}
          </span>
        ) : null}
        <span className="flex-1" />
        <span
          className={cn(
            "flex items-center gap-1 transition-opacity duration-(--duration-press) ease-press group-hover/pane:opacity-100 focus-within:opacity-100",
            focused || zoomed ? "opacity-100" : "opacity-0",
          )}
        >
          {canSplit ? (
            <>
              <IconButton size="sm" label="Split right ⌘D" icon={<Columns2 />} onClick={onSplitRight} />
              <IconButton size="sm" label="Split down ⌘⇧D" icon={<Rows2 />} onClick={onSplitDown} />
            </>
          ) : null}
          <IconButton
            size="sm"
            label={zoomed ? "Show all panes ⌘⇧↵" : "Zoom pane ⌘⇧↵"}
            icon={zoomed ? <Minimize2 /> : <Maximize2 />}
            active={zoomed}
            onClick={onZoom}
          />
          <IconButton size="sm" label="Close terminal ⌘W" icon={<X />} onClick={onClose} />
        </span>
      </header>
      <div className="relative min-h-0 flex-1">{children}</div>
    </section>
  );
};

export { TerminalPane };
