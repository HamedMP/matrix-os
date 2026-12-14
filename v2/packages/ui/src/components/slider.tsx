import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { RefreshCw } from "lucide-react";

import { Button } from "./button";
import { Tooltip } from "./tooltip";

type SliderProps = {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onValueChange: (value: number) => void;
  readonly format: (value: number) => string;
  readonly onReset?: () => void;
  readonly resetLabel?: string;
};

const Slider = ({
  label,
  value,
  min,
  max,
  step,
  onValueChange,
  format,
  onReset,
  resetLabel = "Reset",
}: SliderProps) => (
  <span className="flex items-center gap-3">
    <SliderPrimitive.Root
      aria-label={label}
      value={value}
      min={min}
      max={max}
      step={step}
      onValueChange={(next) => onValueChange(next)}
      className="flex w-35 items-center"
    >
      <SliderPrimitive.Control className="flex h-5 w-full touch-none items-center select-none">
        <SliderPrimitive.Track className="relative h-0.5 w-full rounded-full bg-input">
          <SliderPrimitive.Indicator className="rounded-full bg-primary" />
          <SliderPrimitive.Thumb
            aria-label={label}
            getAriaValueText={(formatted, raw) => (Number.isFinite(raw) ? format(raw) : formatted)}
            className="size-3.5 rounded-full border border-input bg-card shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
    <span className="w-10 text-right text-small text-muted-foreground tabular-nums">{format(value)}</span>
    {onReset === undefined ? null : (
      <Tooltip label={resetLabel}>
        <Button variant="ghost" size="icon-sm" aria-label={resetLabel} onClick={onReset}>
          <RefreshCw className="text-muted-foreground" />
        </Button>
      </Tooltip>
    )}
  </span>
);

export { Slider };
