import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";

type Swatch<T extends string> = { readonly value: T; readonly label: string; readonly content: ReactNode };

type SwatchPickerProps<T extends string> = {
  readonly label: string;
  readonly swatches: readonly Swatch<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
};

const SwatchPicker = <T extends string>({ label, swatches, value, onValueChange }: SwatchPickerProps<T>) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => {
      const swatch = swatches.find((candidate) => candidate.value === next);
      if (swatch) onValueChange(swatch.value);
    }}
    className="grid grid-cols-6 gap-1"
  >
    {swatches.map((swatch) => (
      <Radio.Root
        key={swatch.value}
        value={swatch.value}
        aria-label={swatch.label}
        title={swatch.label}
        className="grid size-8 place-items-center rounded-sm text-muted-foreground outline-none transition-transform duration-(--duration-press) ease-press select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] data-checked:bg-accent data-checked:ring-1 data-checked:ring-input [&_svg]:size-4"
      >
        {swatch.content}
      </Radio.Root>
    ))}
  </RadioGroup>
);

export { SwatchPicker };
