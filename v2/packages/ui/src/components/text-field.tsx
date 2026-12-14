import { Field } from "@base-ui/react/field";
import { Input } from "@base-ui/react/input";
import type { KeyboardEvent, ReactNode } from "react";

type TextFieldProps = {
  readonly label: string;
  readonly hideLabel?: boolean;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string;
  readonly icon?: ReactNode;
  readonly autoFocus?: boolean;
  readonly maxLength?: number;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onBlur?: () => void;
};

const TextField = ({
  label,
  hideLabel = false,
  value,
  onValueChange,
  placeholder,
  icon,
  autoFocus,
  maxLength,
  onKeyDown,
  onBlur,
}: TextFieldProps) => (
  <Field.Root className="flex min-w-0 flex-col gap-1.5">
    <Field.Label className={hideLabel ? "sr-only" : "text-small font-medium text-foreground"}>{label}</Field.Label>
    <span className="relative flex items-center [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:left-3 [&>svg]:size-4 [&>svg]:text-muted-foreground">
      {icon}
      <Input
        value={value}
        onValueChange={(next) => onValueChange(next)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        maxLength={maxLength}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        autoComplete="off"
        spellCheck={false}
        className={`h-9 w-full min-w-0 rounded-md border border-input bg-card text-body text-foreground outline-none placeholder:text-faint-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 ${icon === undefined ? "px-3" : "pr-3 pl-9"}`}
      />
    </span>
  </Field.Root>
);

export { TextField };
