import { LoaderCircle } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "../lib/utils";

type ComposerMenuItem = {
  readonly id: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly description?: string;
  readonly meta?: string;
};

type ComposerMenuProps = {
  readonly id: string;
  readonly heading: string;
  readonly items: readonly ComposerMenuItem[];
  readonly activeId: string | null;
  readonly loading?: boolean;
  readonly empty: string;
  readonly onActive: (id: string) => void;
  readonly onPick: (id: string) => void;
};

const optionId = (menuId: string, itemId: string) => `${menuId}-${itemId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

const ComposerMenu = ({
  id,
  heading,
  items,
  activeId,
  loading = false,
  empty,
  onActive,
  onPick,
}: ComposerMenuProps) => {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!activeId) return;
    list.current?.querySelector(`#${CSS.escape(optionId(id, activeId))}`)?.scrollIntoView({ block: "nearest" });
  }, [activeId, id]);
  return (
    <div className="flex max-h-72 w-full flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md">
      <div className="flex h-7 shrink-0 items-center gap-2 px-2.5 text-caption text-muted-foreground">
        <span className="flex-1">{heading}</span>
        {loading ? <LoaderCircle aria-label="Searching" className="size-3 animate-spin" /> : null}
      </div>
      <div ref={list} id={id} role="listbox" aria-label={heading} className="min-h-0 overflow-y-auto px-1 pb-1">
        {items.length === 0 ? (
          <p className="px-2 py-1.5 text-small text-muted-foreground">{loading ? "Searching…" : empty}</p>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              id={optionId(id, item.id)}
              role="option"
              aria-selected={item.id === activeId}
              onPointerMove={() => {
                if (item.id !== activeId) onActive(item.id);
              }}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => onPick(item.id)}
              className={cn(
                "flex h-row cursor-default items-center gap-2 rounded-sm px-2 text-body select-none",
                "aria-selected:bg-accent [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
              )}
            >
              {item.icon}
              <span className="shrink-0 truncate">{item.label}</span>
              {item.description ? (
                <span className="min-w-0 flex-1 truncate text-small text-muted-foreground">{item.description}</span>
              ) : (
                <span className="flex-1" />
              )}
              {item.meta ? <span className="shrink-0 text-caption text-faint-foreground">{item.meta}</span> : null}
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export { ComposerMenu, optionId, type ComposerMenuItem };
