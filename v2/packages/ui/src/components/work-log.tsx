import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type WorkGroupProps = {
  readonly label: string;
  readonly detail?: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
};

const WorkGroup = ({ label, detail, open, onToggle, children }: WorkGroupProps) => (
  <div className="flex flex-col">
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex h-7 w-fit items-center gap-1.5 rounded-sm pr-1.5 text-body text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
    >
      {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
      <span>{label}</span>
      {detail ? <span className="text-faint-foreground tabular-nums">{`· ${detail}`}</span> : null}
    </button>
    {open ? <div className="flex flex-col gap-0.5 pt-1 pb-1">{children}</div> : null}
  </div>
);

type WorkRowProps = {
  readonly icon: ReactNode;
  readonly verb: string;
  readonly detail: string;
  readonly state: "running" | "done" | "failed" | "cancelled";
  readonly prose?: boolean;
  readonly expanded?: ReactNode;
};

const WorkRow = ({ icon, verb, detail, state, prose = false, expanded }: WorkRowProps) => (
  <div className="flex flex-col">
    <div
      className={cn(
        "flex h-7 min-w-0 items-center gap-2.5 text-body [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        state === "cancelled" && "opacity-60",
      )}
    >
      {icon}
      <span className={cn("shrink-0 font-medium", state === "running" && "animate-pulse")}>{verb}</span>
      <span
        className={cn(
          "min-w-0 truncate text-muted-foreground",
          prose ? "text-body" : "font-mono text-mono",
          state === "failed" && "text-status-failed-text",
        )}
        title={detail}
      >
        {detail}
      </span>
    </div>
    {expanded}
  </div>
);

export { WorkGroup, WorkRow };
