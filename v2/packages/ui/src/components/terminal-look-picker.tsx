import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check } from "lucide-react";

type LookOption<T extends string> = {
  readonly value: T;
  readonly label: string;
  readonly background: string;
  readonly foreground: string;
  readonly branch: string;
  readonly change: string;
};

type TerminalLookPickerProps<T extends string> = {
  readonly label: string;
  readonly options: readonly LookOption<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
};

const TerminalLookPicker = <T extends string>({ label, options, value, onValueChange }: TerminalLookPickerProps<T>) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => {
      const option = options.find((candidate) => candidate.value === next);
      if (option) onValueChange(option.value);
    }}
    className="grid grid-cols-4 gap-2.5"
  >
    {options.map((option) => (
      <Radio.Root
        key={option.value}
        value={option.value}
        className="group flex flex-col gap-2 rounded-lg border border-border p-2 text-left outline-none select-none hover:border-input focus-visible:ring-2 focus-visible:ring-ring data-checked:border-foreground data-checked:ring-1 data-checked:ring-foreground"
      >
        <span
          aria-hidden="true"
          className="flex flex-col overflow-hidden rounded-sm px-2.5 py-2 font-mono text-mono whitespace-nowrap"
          style={{ background: option.background, color: option.foreground }}
        >
          <span className="truncate">~/project $ git status</span>
          <span className="truncate" style={{ color: option.branch }}>
            On branch main
          </span>
          <span className="truncate">
            <span style={{ color: option.change }}>M</span> src/app.tsx
          </span>
        </span>
        <span className="flex items-center justify-between gap-2 px-0.5 text-body">
          {option.label}
          <Radio.Indicator className="flex">
            <Check className="size-3.5" aria-hidden="true" />
          </Radio.Indicator>
        </span>
      </Radio.Root>
    ))}
  </RadioGroup>
);

export { TerminalLookPicker, type LookOption };
