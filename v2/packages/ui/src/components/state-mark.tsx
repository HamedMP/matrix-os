import { Check, CircleAlert, CircleX, LoaderCircle } from "lucide-react";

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

const glyph = (status: Status) => {
  if (status === "working") return <LoaderCircle className="size-3 animate-spin text-status-working-text" />;
  if (status === "done") return <Check className="size-3 text-status-done-text" />;
  if (status === "needs-you") return <CircleAlert className="size-3 text-status-needs-you-text" />;
  if (status === "failed") return <CircleX className="size-3 text-status-failed-text" />;
  return <i className="size-1.5 rounded-full bg-status-idle" />;
};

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
