import { useRender } from "@base-ui/react/use-render";
import { mergeProps } from "@base-ui/react/merge-props";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { Kbd } from "./kbd";

type SidebarRowProps = useRender.ComponentProps<"button"> & {
  readonly icon: ReactNode;
  readonly label: string;
  readonly meta?: ReactNode;
  /** Sits right after the label, e.g. a computer's status dot. */
  readonly after?: ReactNode;
  readonly selected?: boolean;
};

const SidebarRow = ({ icon, label, meta, after, selected = false, render, className, ...props }: SidebarRowProps) =>
  useRender({
    defaultTagName: "button",
    render,
    props: mergeProps<"button">(
      {
        className: cn(
          "flex h-row w-full items-center gap-2.5 rounded-sm px-2 text-left text-body text-foreground outline-none select-none hover:bg-sidebar-hover focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-sidebar-selected [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
          className,
        ),
        "aria-current": selected ? "page" : undefined,
        children: (
          <>
            {icon}
            {after === undefined ? (
              <span className="min-w-0 flex-1 truncate">{label}</span>
            ) : (
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="truncate">{label}</span>
                {after}
              </span>
            )}
            {meta === undefined ? null : (
              <span className="flex shrink-0 items-center gap-1.5 text-caption text-faint-foreground tabular-nums">
                {meta}
              </span>
            )}
          </>
        ),
      },
      props,
    ),
  });

type SectionHeaderProps = {
  readonly label: string;
  readonly count?: number;
  readonly hint?: string;
  readonly actions?: ReactNode;
  readonly expanded: boolean;
  readonly onToggle: () => void;
};

const SectionHeader = ({ label, count, hint, actions, expanded, onToggle }: SectionHeaderProps) => (
  <div className="flex h-6.5 items-center gap-1 px-2 text-small text-muted-foreground">
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "size-3.5 transition-transform duration-(--duration-press) ease-press",
          expanded ? "" : "-rotate-90",
        )}
      />
      <span className="truncate">{label}</span>
      {count === undefined ? null : <span className="text-faint-foreground tabular-nums">{count}</span>}
    </button>
    {hint ? (
      <Kbd tone="hint" aria-hidden="true" className="hidden hints-session:inline-flex">
        {hint}
      </Kbd>
    ) : null}
    {actions}
  </div>
);

export { SectionHeader, SidebarRow };
