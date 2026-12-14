import { Button } from "@mos/ui/components/button";
import { cn } from "@mos/ui/lib/utils";
import { CircleAlert, Info } from "lucide-react";
import type { ReactNode } from "react";

import type { Notice } from "./theme-actions";

type NoticeLineProps = {
  readonly notice: Notice;
  readonly onDismiss: () => void;
  readonly action?: ReactNode;
};

export const NoticeLine = ({ notice, onDismiss, action }: NoticeLineProps) => (
  <div
    role={notice.tone === "error" ? "alert" : "status"}
    className={cn(
      "flex min-h-8 items-center gap-2 rounded-md bg-muted px-3 text-small [&>svg]:size-4 [&>svg]:shrink-0",
      notice.tone === "error" ? "text-destructive" : "text-muted-foreground",
    )}
  >
    {notice.tone === "error" ? <CircleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
    <span className="min-w-0 flex-1 text-pretty">{notice.text}</span>
    {action}
    <Button variant="ghost" onClick={onDismiss}>
      Dismiss
    </Button>
  </div>
);
