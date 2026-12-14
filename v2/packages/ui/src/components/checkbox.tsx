import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

type CheckboxProps = {
  readonly label: string;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly icon?: ReactNode;
};

const Checkbox = ({ label, checked, onCheckedChange, icon }: CheckboxProps) => (
  <label className="flex min-h-row items-center gap-2 text-body text-foreground select-none [&>svg]:size-4 [&>svg]:text-muted-foreground [&>[data-slot=place-icon]]:shrink-0">
    <CheckboxPrimitive.Root
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next)}
      className="relative grid size-4 shrink-0 place-items-center rounded-sm border border-input bg-card text-primary-foreground outline-none before:absolute before:-inset-1.5 focus-visible:ring-2 focus-visible:ring-ring data-checked:border-primary data-checked:bg-primary"
    >
      <CheckboxPrimitive.Indicator className="grid place-items-center">
        <Check className="size-3" strokeWidth={3} aria-hidden="true" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
    {icon}
    <span className="min-w-0 truncate">{label}</span>
  </label>
);

export { Checkbox };
