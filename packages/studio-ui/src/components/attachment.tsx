import { FileText, Image, X } from "lucide-react";
import { Icon } from "../foundations/icons";
import { cx } from "../lib/cx";
import { IconButton } from "./button";
import { Spinner } from "./status";

export type AttachmentState = "uploading" | "ready" | "failed";

/**
 * Studio/Composer attachment: a file or image added to the next message, shown inside the
 * Composer (3034:634) above the text. 24px, radius 6, sunken fill; uploading shows the working
 * spinner, failed uses the failed text. The × removes it before sending.
 */
export function AttachmentChip({ name, meta, image = false, state = "ready", onRemove, className }: {
  name: string;
  /** Size, e.g. "48 KB". */
  meta?: string;
  image?: boolean;
  state?: AttachmentState;
  onRemove?(): void;
  className?: string;
}) {
  return (
    <span
      data-state={state}
      className={cx(
        "inline-flex h-6 max-w-[240px] items-center gap-1.5 rounded-sm border border-border-default bg-surface-sunken pl-2",
        onRemove ? "pr-0.5" : "pr-2",
        className,
      )}
    >
      {state === "uploading" ? <Spinner size={12} /> : <Icon icon={image ? Image : FileText} size={12} className={state === "failed" ? "text-status-failed" : "text-text-muted"} />}
      <span className={cx("type-caption-medium min-w-0 truncate", state === "failed" ? "text-status-failed" : "text-text-primary")}>{name}</span>
      {meta ? <span className="type-caption shrink-0 text-text-faint">{state === "failed" ? "Failed" : meta}</span> : null}
      {onRemove ? <IconButton label={`Remove ${name}`} onClick={onRemove} className="size-5! rounded-sm"><Icon icon={X} size={12} /></IconButton> : null}
    </span>
  );
}
