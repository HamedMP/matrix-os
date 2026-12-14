import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";

type Segment<T extends string> = { readonly value: T; readonly label: string };

type SegmentedControlProps<T extends string> = {
  readonly label: string;
  readonly segments: readonly Segment<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
};

const SegmentedControl = <T extends string>({ label, segments, value, onValueChange }: SegmentedControlProps<T>) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => {
      const segment = segments.find((candidate) => candidate.value === next);
      if (segment) onValueChange(segment.value);
    }}
    className="grid auto-cols-fr grid-flow-col gap-1 rounded-md bg-accent p-1"
  >
    {segments.map((segment) => (
      <Radio.Root
        key={segment.value}
        value={segment.value}
        className="inline-flex h-control items-center justify-center rounded-sm px-2 text-body font-medium text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-card data-checked:text-foreground data-checked:shadow-xs"
      >
        {segment.label}
      </Radio.Root>
    ))}
  </RadioGroup>
);

export { SegmentedControl };
