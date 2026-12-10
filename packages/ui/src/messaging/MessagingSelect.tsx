import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";

export interface MessagingSelectOption { value: string; label: string; disabled?: boolean }

/** The shared Select, sized and labelled for messaging settings pickers. */
export function MessagingSelect({ label, value, options, onChange, disabled, tone, displayValue }: {
  label: string; value: string; options: readonly MessagingSelectOption[]; onChange: (value: string) => void;
  disabled?: boolean; tone?: "studio"; displayValue?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size="sm" tone={tone} aria-label={label}><SelectValue>{displayValue}</SelectValue></SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={option.value} disabled={option.disabled}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
