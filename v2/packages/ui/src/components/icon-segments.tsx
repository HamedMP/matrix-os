import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";

import { Tooltip } from "./tooltip";

type IconSegment<T extends string> = { readonly value: T; readonly label: string; readonly icon: ReactNode };

type IconSegmentsProps<T extends string> = {
  readonly label: string;
  readonly segments: readonly IconSegment<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
};

const IconSegments = <T extends string>({ label, segments, value, onValueChange }: IconSegmentsProps<T>) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => {
      const segment = segments.find((candidate) => candidate.value === next);
      if (segment) onValueChange(segment.value);
    }}
    className="flex shrink-0 items-center rounded-md bg-muted p-0.5"
  >
    {segments.map((segment) => (
      <Tooltip key={segment.value} label={segment.label}>
        <Radio.Root
          value={segment.value}
          aria-label={segment.label}
          className="grid h-5 w-6.5 place-items-center rounded-sm text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-checked:bg-background data-checked:text-foreground data-checked:shadow-xs [&_svg]:size-3.5"
        >
          {segment.icon}
        </Radio.Root>
      </Tooltip>
    ))}
  </RadioGroup>
);

export { IconSegments, type IconSegment };
