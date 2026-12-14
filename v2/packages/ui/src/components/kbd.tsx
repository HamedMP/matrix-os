import type { ComponentProps } from "react";

import { cn } from "../lib/utils";

const Kbd = ({ className, ...props }: ComponentProps<"kbd">) => (
  <kbd
    data-slot="kbd"
    className={cn(
      "pointer-events-none inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm border border-border px-1 font-sans text-caption text-faint-foreground select-none",
      className,
    )}
    {...props}
  />
);

export { Kbd };
