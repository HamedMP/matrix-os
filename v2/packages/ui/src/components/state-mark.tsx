import { LoaderCircle } from "lucide-react";

import { cn } from "../lib/utils";
import type { Status } from "./status";

const labels: Record<Status, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
};

type StateMarkProps = { readonly status: Status; readonly className?: string };

const dots: Record<Exclude<Status, "working">, string> = {
  done: "bg-status-done",
  "needs-you": "bg-status-needs-you",
  failed: "bg-status-failed",
  idle: "bg-status-idle",
};

const glyph = (status: Status) =>
  status === "working" ? (
    <LoaderCircle className="size-3 animate-spin text-status-working" />
  ) : (
    <i className={cn("size-2 rounded-full", dots[status])} />
  );

const StateMark = ({ status, className }: StateMarkProps) => (
  <span
    data-slot="state-mark"
    role="img"
    aria-label={labels[status]}
    title={labels[status]}
    className={cn("inline-flex w-3.5 shrink-0 items-center justify-center [&_svg]:stroke-[2.3]", className)}
  >
    {glyph(status)}
  </span>
);

export { StateMark };
