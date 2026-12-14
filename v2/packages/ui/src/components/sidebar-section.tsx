import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { Kbd } from "./kbd";

type SidebarSectionProps = {
  readonly label: string;
  readonly count: number;
  readonly hint: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly actions: ReactNode;
  readonly children: ReactNode;
};

export const SidebarSection = ({ label, count, hint, expanded, onToggle, actions, children }: SidebarSectionProps) => (
  <Collapsible.Root open={expanded} onOpenChange={onToggle} data-slot="sidebar-section">
    <div className="mt-2 flex items-center gap-px border-t border-sidebar-line pt-1 text-sidebar-section text-muted-foreground">
      <Collapsible.Trigger
        title={`${expanded ? "Collapse" : "Expand"} ${label} · Enter`}
        className="flex h-sidebar-heading min-w-0 flex-1 items-center gap-1 rounded-sidebar py-1 text-left outline-none select-none hover:bg-sidebar-soft focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
      >
        <ChevronDown
          aria-hidden="true"
          className="h-3.25 w-sidebar-icon shrink-0 transition-transform duration-(--duration-press) ease-press"
          strokeWidth={1.9}
          style={{ transform: expanded ? "none" : "rotate(-90deg)" }}
        />
        <span className="truncate">{label}</span>
        <span className="text-sidebar-meta tabular-nums">{count}</span>
        <Kbd tone="hint" aria-hidden="true" className="ml-auto hidden hints-session:inline-flex">
          {hint}
        </Kbd>
      </Collapsible.Trigger>
      <div className="flex items-center gap-px [&_button]:size-sidebar-action [&_button]:gap-1.75 [&_button]:rounded-sidebar [&_button]:border-0 [&_button]:text-sidebar-section [&_button:hover]:bg-sidebar-soft [&_svg]:size-sidebar-icon! [&_svg]:stroke-[1.9]">
        {actions}
      </div>
    </div>
    <Collapsible.Panel
      inert={!expanded}
      data-slot="sidebar-panel"
      className="transition-[opacity,transform] ease-settle data-ending-style:opacity-0 data-starting-style:opacity-0 data-starting-style:transform-(--shift) data-ending-style:transform-(--shift) [--shift:var(--sidebar-fold-shift,translateY(-4px))]"
      style={{
        transitionDuration: expanded
          ? "var(--sidebar-fold-time, var(--duration-menu-in))"
          : "var(--sidebar-fold-time, var(--duration-menu-out))",
      }}
    >
      {children}
    </Collapsible.Panel>
  </Collapsible.Root>
);
