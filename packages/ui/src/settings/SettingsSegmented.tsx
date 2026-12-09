import * as TabsPrimitive from "@radix-ui/react-tabs";

/**
 * A small segmented choice for Settings pages (Cost/Tokens, ranges), built on
 * the same Radix Tabs primitive as the shared Share controls, so Web and
 * Electron get one accessible implementation (arrow keys, roles, focus).
 */
export function SettingsSegmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string }>;
  onChange(value: T): void;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={(next) => onChange(next as T)} activationMode="manual">
      <TabsPrimitive.List aria-label={label} className="mx-segmented">
        {options.map((option) => (
          <TabsPrimitive.Trigger key={option.id} value={option.id}>{option.label}</TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
