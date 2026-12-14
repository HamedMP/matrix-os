import { Columns2, Maximize2, Minimize2, Power, Rows2, X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { IconButton } from "./icon-button";

type TerminalPaneProps = {
  readonly title: string;
  readonly detail?: string;
  readonly leading: ReactNode;
  readonly chip: ReactNode;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly canSplit: boolean;
  readonly onSplitRight: () => void;
  readonly onSplitDown: () => void;
  readonly onZoom: () => void;
  readonly onClose: () => void;
  readonly onEnd?: () => void;
  readonly onPointerDown?: () => void;
  readonly children: ReactNode;
};

const TerminalPane = ({
  title,
  detail,
  leading,
  chip,
  focused,
  zoomed,
  canSplit,
  onSplitRight,
  onSplitDown,
  onZoom,
  onClose,
  onEnd,
  onPointerDown,
  children,
}: TerminalPaneProps) => (
  <section
    aria-label={title}
    data-focused={focused ? "" : undefined}
    onPointerDownCapture={onPointerDown}
    className={cn(
      "flex size-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-background",
      focused ? "border-ring" : "border-border",
    )}
  >
    <header className="flex h-7.5 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3 select-none">
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-3.5">
        {leading}
      </span>
      <span className="truncate font-mono text-mono font-medium text-foreground">{title}</span>
      {detail ? <span className="min-w-0 truncate font-mono text-mono text-faint-foreground">{detail}</span> : null}
      <span className="flex-1" />
      {chip}
      <span className="flex items-center gap-1">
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
        {onEnd ? <IconButton size="sm" label="End terminal ⌥⌘W" icon={<Power />} onClick={onEnd} /> : null}
        <IconButton size="sm" label="Close pane · keeps running ⌘W" icon={<X />} onClick={onClose} />
      </span>
    </header>
    <div className="relative min-h-0 flex-1">{children}</div>
  </section>
);

export { TerminalPane };
