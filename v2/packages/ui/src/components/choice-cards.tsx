import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";

type Choice<T extends string> = { readonly value: T; readonly label: string; readonly preview: ReactNode };

type ChoiceCardsProps<T extends string> = {
  readonly label: string;
  readonly choices: readonly Choice<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
};

const ChoiceCards = <T extends string>({ label, choices, value, onValueChange }: ChoiceCardsProps<T>) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => onValueChange(next as T)}
    className="grid grid-cols-3 gap-3"
  >
    {choices.map((choice) => (
      <Radio.Root
        key={choice.value}
        value={choice.value}
        className="group flex flex-col gap-2 rounded-lg text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="overflow-hidden rounded-md border border-border transition-[box-shadow] duration-150 ease-out group-hover:border-input group-data-checked:border-foreground group-data-checked:ring-1 group-data-checked:ring-foreground">
          {choice.preview}
        </span>
        <span className="flex items-center gap-2 text-body">
          <span className="grid size-3.5 place-items-center rounded-full border border-input group-data-checked:border-foreground">
            <Radio.Indicator className="size-1.5 rounded-full bg-foreground" />
          </span>
          {choice.label}
        </span>
      </Radio.Root>
    ))}
  </RadioGroup>
);

export { ChoiceCards };
