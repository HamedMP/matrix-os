import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";

export interface MessagingSelectOption { value: string; label: string }

/** The shared Select, sized and labelled for messaging settings pickers. */
export function MessagingSelect({ label, value, options, onChange, disabled }: {
  label: string; value: string; options: readonly MessagingSelectOption[]; onChange: (value: string) => void; disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger size="sm" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
