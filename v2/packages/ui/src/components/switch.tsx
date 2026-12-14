import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

type SwitchProps = {
  readonly label: string;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
};

const Switch = ({ label, checked, onCheckedChange, disabled = false }: SwitchProps) => (
  <SwitchPrimitive.Root
    aria-label={label}
    checked={checked}
    disabled={disabled}
    onCheckedChange={(next) => onCheckedChange(next)}
    className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-input p-0.5 outline-none transition-colors duration-(--duration-press) ease-press before:absolute before:-inset-1.5 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 data-checked:bg-primary"
  >
    <SwitchPrimitive.Thumb className="size-3 rounded-full bg-card shadow-xs transition-transform duration-(--duration-press) ease-press data-checked:translate-x-3" />
  </SwitchPrimitive.Root>
);

export { Switch };
