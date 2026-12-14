import { Input } from "@base-ui/react/input";
import type { ReactNode, Ref } from "react";

type NameFieldProps = {
  readonly label: string;
  readonly mark: ReactNode;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly invalid?: boolean;
  readonly describedBy?: string;
  readonly inputRef?: Ref<HTMLInputElement>;
  readonly autoFocus?: boolean;
};

const NameField = ({
  label,
  mark,
  value,
  onValueChange,
  placeholder,
  maxLength,
  invalid = false,
  describedBy,
  inputRef,
  autoFocus,
}: NameFieldProps) => (
  <label
    data-invalid={invalid ? "" : undefined}
    className="flex h-10 items-center gap-2.5 rounded-md border border-input bg-card px-3 transition-[border-color,box-shadow] duration-(--duration-press) ease-press focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30 data-invalid:border-destructive data-invalid:ring-destructive/20"
  >
    {mark}
    <Input
      ref={inputRef}
      aria-label={label}
      aria-invalid={invalid}
      aria-describedby={describedBy}
      value={value}
      onValueChange={(next) => onValueChange(next)}
      onFocus={(event) => event.currentTarget.select()}
      placeholder={placeholder}
      maxLength={maxLength}
      autoFocus={autoFocus}
      autoComplete="off"
      spellCheck={false}
      className="h-full min-w-0 flex-1 bg-transparent text-body font-medium text-foreground outline-none placeholder:font-normal placeholder:text-faint-foreground"
    />
  </label>
);

export { NameField };
