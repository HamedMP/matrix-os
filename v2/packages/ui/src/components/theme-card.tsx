import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Copy, Moon, Sun } from "lucide-react";
import type { CSSProperties } from "react";

import { Button } from "./button";
import { Tooltip } from "./tooltip";

type Swatch = { readonly surface: string; readonly chrome: string; readonly ink: string };

type ThemeOption<T extends string> = {
  readonly value: T;
  readonly name: string;
  readonly light: Swatch;
  readonly dark: Swatch;
};

type ThemeCardsProps<T extends string> = {
  readonly label: string;
  readonly themes: readonly ThemeOption<T>[];
  readonly value: T;
  readonly onValueChange: (value: T) => void;
  readonly onDuplicate: (value: T) => void;
};

declare module "react" {
  interface CSSProperties {
    [variable: `--theme-${string}`]: string;
  }
}

const previewStyle = (light: Swatch, dark: Swatch): CSSProperties => ({
  "--theme-light-surface": light.surface,
  "--theme-light-chrome": light.chrome,
  "--theme-light-ink": light.ink,
  "--theme-dark-surface": dark.surface,
  "--theme-dark-chrome": dark.chrome,
  "--theme-dark-ink": dark.ink,
});

const Badge = ({ dark }: { readonly dark: boolean }) => (
  <span className="absolute bottom-1 left-1 hidden size-4 place-items-center rounded-full border border-border bg-card text-foreground shadow-xs group-data-checked:grid [&_svg]:size-2.5">
    {dark ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
  </span>
);

const ThemeCards = <T extends string>({ label, themes, value, onValueChange, onDuplicate }: ThemeCardsProps<T>) => (
  <div className="@container">
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        const theme = themes.find((candidate) => candidate.value === next);
        if (theme) onValueChange(theme.value);
      }}
      className="grid grid-cols-3 gap-3 @2xl:grid-cols-6"
    >
      {themes.map((theme) => (
        <span key={theme.value} className="relative flex min-w-0">
          <Radio.Root
            value={theme.value}
            aria-label={theme.name}
            style={previewStyle(theme.light, theme.dark)}
            className="group flex w-full min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card p-1.5 text-left outline-none select-none hover:border-input focus-visible:ring-2 focus-visible:ring-ring data-checked:border-foreground data-checked:ring-1 data-checked:ring-foreground"
          >
            <span aria-hidden="true" className="grid h-14 grid-cols-2 overflow-hidden rounded-md">
              <span className="relative bg-linear-to-br from-(--theme-light-chrome) to-(--theme-light-surface)">
                <span className="absolute top-2 right-2 h-1 w-1/2 rounded-full bg-(--theme-light-ink) opacity-20" />
                <Badge dark={false} />
              </span>
              <span className="relative bg-linear-to-br from-(--theme-dark-chrome) to-(--theme-dark-surface)">
                <span className="absolute top-2 right-2 h-1 w-1/2 rounded-full bg-(--theme-dark-ink) opacity-30" />
                <Badge dark />
              </span>
            </span>
            <span className="flex h-5 items-center pr-6 pl-0.5 text-small font-medium text-foreground">
              <span className="min-w-0 truncate">{theme.name}</span>
            </span>
          </Radio.Root>
          <span className="absolute right-1.5 bottom-1.5">
            <Tooltip label={`Duplicate ${theme.name}`}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`Duplicate ${theme.name}`}
                onClick={() => onDuplicate(theme.value)}
              >
                <Copy className="text-muted-foreground" />
              </Button>
            </Tooltip>
          </span>
        </span>
      ))}
    </RadioGroup>
  </div>
);

export { ThemeCards, type ThemeOption };
