"use client";

// The shared checkbox for Web and Electron surfaces (the `radix-ui` primitive with the shell's shadcn look),
// so packages/ui never restyles a native input. `tone="studio"` uses the Studio tokens (`.st-checkbox`).
import * as React from "react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { Check } from "lucide-react";
import { twMerge } from "tailwind-merge";
import { cn as joinClasses } from "./cn";

const cn = (...values: (string | undefined | null | false)[]) => twMerge(joinClasses(...values));

export type CheckboxProps = React.ComponentProps<typeof CheckboxPrimitive.Root> & { tone?: "studio" };

function Checkbox({ className, tone, ...props }: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={tone === "studio" ? cn("st-checkbox", className) : cn(
        "peer size-4 shrink-0 rounded-[4px] border border-input shadow-xs transition-shadow outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator data-slot="checkbox-indicator" className={tone === "studio" ? "st-checkbox-indicator" : "flex items-center justify-center text-current"}>
        <Check aria-hidden className={tone === "studio" ? undefined : "size-3.5"} strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
