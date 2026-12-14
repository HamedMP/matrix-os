import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check } from "lucide-react";

import { cn } from "../lib/utils";
import type { TagColor } from "./place-icon";

const dotTones: Record<TagColor, string> = {
  gray: "bg-muted-foreground",
  amber: "bg-tag-amber",
  teal: "bg-tag-teal",
  orange: "bg-tag-orange",
  green: "bg-tag-green",
  blue: "bg-tag-blue",
  purple: "bg-tag-purple",
  pink: "bg-tag-pink",
};

type ColorOption = { readonly value: TagColor; readonly label: string };

type ColorPaletteProps = {
  readonly label: string;
  readonly colors: readonly ColorOption[];
  readonly value: TagColor;
  readonly onValueChange: (value: TagColor) => void;
};

const ColorPalette = ({ label, colors, value, onValueChange }: ColorPaletteProps) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => {
      const color = colors.find((candidate) => candidate.value === next);
      if (color) onValueChange(color.value);
    }}
    className="flex justify-between"
  >
    {colors.map((color) => (
      <Radio.Root
        key={color.value}
        value={color.value}
        aria-label={color.label}
        title={color.label}
        className="group/swatch grid size-8 place-items-center rounded-sm outline-none transition-[transform,background-color] duration-(--duration-press) ease-press select-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97]"
      >
        <span
          aria-hidden="true"
          className={cn(
            "grid size-5 place-items-center rounded-full text-primary-foreground shadow-[inset_0_0_0_1px_var(--shadow-contact)]",
            dotTones[color.value],
          )}
        >
          <Check
            strokeWidth={3}
            className="size-3 scale-50 opacity-0 transition-[opacity,scale] duration-(--duration-press) ease-press group-data-checked/swatch:scale-100 group-data-checked/swatch:opacity-100"
          />
        </span>
      </Radio.Root>
    ))}
  </RadioGroup>
);

export { ColorPalette, type ColorOption };
