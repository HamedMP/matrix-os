import { CircleAlert, Info, X } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { Tooltip } from "./tooltip";

type ComposerNoticeProps = {
  readonly tone?: "warning" | "info";
  readonly children: ReactNode;
  readonly actions?: ReactNode;
  readonly onDismiss?: () => void;
};

const ComposerNotice = ({ tone = "warning", children, actions, onDismiss }: ComposerNoticeProps) => (
  <div
    role="status"
    className={cn(
      "-mb-3 flex min-h-11 items-start gap-2 rounded-t-xl border border-b-0 px-3.5 pt-2 pb-5 text-small",
      tone === "warning"
        ? "border-status-needs-you/30 bg-status-needs-you-tint text-foreground"
        : "border-border bg-muted text-foreground",
    )}
  >
    <span
      className={cn(
        "mt-px shrink-0 [&_svg]:size-3.5",
        tone === "warning" ? "text-status-needs-you-text" : "text-muted-foreground",
      )}
    >
      {tone === "warning" ? <CircleAlert /> : <Info />}
    </span>
    <span className="min-w-0 flex-1 text-pretty">{children}</span>
    {actions ? <span className="flex shrink-0 items-center gap-1">{actions}</span> : null}
    {onDismiss ? (
      <Tooltip label="Dismiss" side="top">
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="relative grid size-4 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none before:absolute before:-inset-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
        >
          <X />
        </button>
      </Tooltip>
    ) : null}
  </div>
);

export { ComposerNotice };
