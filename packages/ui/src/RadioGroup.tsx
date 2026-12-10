"use client";

// The shared radio group for Web and Electron surfaces (the `radix-ui` primitive with the shell's shadcn look), so
// packages/ui never restyles a native input. `tone="studio"` uses the Studio tokens (`.st-radio`).
import * as React from "react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { twMerge } from "tailwind-merge";
import { cn as joinClasses } from "./cn";

const cn = (...values: (string | undefined | null | false)[]) => twMerge(joinClasses(...values));

function RadioGroup({ className, ...props }: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={cn("grid gap-2", className)} {...props} />;
}

function RadioGroupItem({ className, tone, ...props }: React.ComponentProps<typeof RadioGroupPrimitive.Item> & { tone?: "studio" }) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={tone === "studio" ? cn("st-radio", className) : cn(
        "aspect-square size-4 shrink-0 rounded-full border border-input shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary",
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator data-slot="radio-group-indicator" className={tone === "studio" ? "st-radio-indicator" : "flex items-center justify-center"}>
        {tone === "studio" ? null : <span className="size-2 rounded-full bg-primary" />}
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  );
}

export { RadioGroup, RadioGroupItem };
