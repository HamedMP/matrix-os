import type { ComponentProps } from "react";

import { cn } from "../lib/utils";

type KbdProps = ComponentProps<"kbd"> & { readonly tone?: "quiet" | "hint" };

const Kbd = ({ className, tone = "quiet", ...props }: KbdProps) => (
  <kbd
    data-slot="kbd"
    className={cn(
      "pointer-events-none inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border px-1 font-sans text-caption select-none",
      tone === "hint"
        ? "border-input bg-background font-medium text-foreground tabular-nums"
        : "border-border text-faint-foreground",
      className,
    )}
    {...props}
  />
);

export { Kbd };
