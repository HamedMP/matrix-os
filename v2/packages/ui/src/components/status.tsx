import { cva } from "class-variance-authority";

import { cn } from "../lib/utils";

type Status = "working" | "needs-you" | "done" | "failed" | "idle";

const statusLabels: Record<Status, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
};

const statuses: readonly Status[] = ["working", "needs-you", "done", "failed", "idle"];

const pillVariants = cva("inline-grid h-5 items-center justify-items-center rounded-sm px-1.5 text-small font-medium", {
  variants: {
    status: {
      working: "bg-status-working-tint text-status-working-text",
      "needs-you": "bg-status-needs-you-tint text-status-needs-you-text",
      done: "bg-status-done-tint text-status-done-text",
      failed: "bg-status-failed-tint text-status-failed-text",
      idle: "bg-accent text-muted-foreground",
    },
  },
});

const dotVariants = cva("inline-block size-1.5 shrink-0 rounded-full", {
  variants: {
    status: {
      working: "bg-status-working",
      "needs-you": "bg-status-needs-you",
      done: "bg-status-done",
      failed: "bg-status-failed",
      idle: "bg-status-idle",
    },
  },
});

type StatusProps = { readonly status: Status; readonly className?: string };

const StatusPill = ({ status, className }: StatusProps) => (
  <span data-slot="status-pill" className={cn(pillVariants({ status }), className)}>
    {statuses.map((each) => (
      <span
        key={each}
        aria-hidden={each === status ? undefined : true}
        className={cn("col-start-1 row-start-1", each !== status && "invisible")}
      >
        {statusLabels[each]}
      </span>
    ))}
  </span>
);

const StatusDot = ({ status, className }: StatusProps) => (
  <span
    data-slot="status-dot"
    role="img"
    aria-label={statusLabels[status]}
    className={cn(dotVariants({ status }), className)}
  />
);

export { StatusDot, StatusPill, type Status };
