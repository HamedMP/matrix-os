import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import type { TagColor } from "./place-icon";

const checkedTones: Record<TagColor, string> = {
  gray: "data-checked:text-foreground",
  amber: "data-checked:text-tag-amber",
  teal: "data-checked:text-tag-teal",
  orange: "data-checked:text-tag-orange",
  green: "data-checked:text-tag-green",
  blue: "data-checked:text-tag-blue",
  purple: "data-checked:text-tag-purple",
  pink: "data-checked:text-tag-pink",
};

type IconOption<T extends string> = { readonly value: T; readonly label: string; readonly icon: ReactNode };

type IconPaletteProps<T extends string> = {
  readonly label: string;
  readonly icons: readonly IconOption<T>[];
  readonly value: string;
  readonly color: TagColor;
  readonly onValueChange: (value: T) => void;
};

const IconPalette = <T extends string>({ label, icons, value, color, onValueChange }: IconPaletteProps<T>) => (
  <RadioGroup
    aria-label={label}
    value={value}
    onValueChange={(next) => {
      const icon = icons.find((candidate) => candidate.value === next);
      if (icon) onValueChange(icon.value);
    }}
    className="flex justify-between"
  >
    {icons.map((icon) => (
      <Radio.Root
        key={icon.value}
        value={icon.value}
        aria-label={icon.label}
        title={icon.label}
        className={cn(
          "grid size-8 place-items-center rounded-sm text-muted-foreground outline-none transition-[transform,background-color,color] duration-(--duration-press) ease-press select-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] data-checked:bg-accent [&_svg]:size-4.5",
          checkedTones[color],
        )}
      >
        {icon.icon}
      </Radio.Root>
    ))}
  </RadioGroup>
);

export { IconPalette, type IconOption };
