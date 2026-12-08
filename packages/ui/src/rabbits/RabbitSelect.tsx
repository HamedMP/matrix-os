import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";

/** Rabbits' pickers on the shared Studio Select (Figma 03 `3030:209`). An empty value shows the placeholder. */
export function RabbitSelect<Value extends string>({ label, value, options, onChange, placeholder, disabled }: {
  label: string;
  value: Value | "";
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as Value)} disabled={disabled}>
      <SelectTrigger tone="studio" aria-label={label}>
        <SelectValue placeholder={placeholder ?? label} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
