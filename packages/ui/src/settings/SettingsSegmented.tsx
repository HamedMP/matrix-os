import * as TabsPrimitive from "@radix-ui/react-tabs";
import type { ReactNode } from "react";

/**
 * A small segmented choice for Settings pages (Cost/Tokens, ranges), built on
 * the same Radix Tabs primitive as the shared Share controls, so Web and
 * Electron get one accessible implementation (arrow keys, roles, focus).
 */
export function SettingsSegmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  /** `icon` is decorative (aria-hidden); the label names the tab. */
  options: ReadonlyArray<{ id: T; label: string; icon?: ReactNode }>;
  onChange(value: T): void;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={(next) => onChange(next as T)} activationMode="manual">
      <TabsPrimitive.List aria-label={label} className="mx-segmented">
        {options.map((option) => (
          <TabsPrimitive.Trigger key={option.id} value={option.id}>{option.icon}{option.label}</TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
