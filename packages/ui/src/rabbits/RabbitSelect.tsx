import { useContext } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { RabbitStudioPresentation } from "./studio-rabbit-navigation.js";

/** Rabbits' pickers on the shared Select. An empty value shows the placeholder. */
export function RabbitSelect<Value extends string>({ label, value, options, onChange, placeholder, disabled }: {
  label: string;
  value: Value | "";
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const studio = useContext(RabbitStudioPresentation);
  return (
    <Select value={value} onValueChange={(next) => onChange(next as Value)} disabled={disabled}>
      <SelectTrigger size="sm" aria-label={label}>
        <SelectValue placeholder={placeholder ?? label} />
      </SelectTrigger>
      <SelectContent data-rabbits-studio={studio || undefined}>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
