import type { LibraryColor, LibraryIcon } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { InlineTitle } from "@mos/ui/components/inline-title";
import { Popover } from "@mos/ui/components/popover";
import { SwatchPicker } from "@mos/ui/components/swatch-picker";
import type { ReactNode } from "react";

import { colorSwatches, iconSwatches, libraryIcon } from "./icons";

type Item = { readonly name: string; readonly icon: LibraryIcon; readonly color: LibraryColor };

type LibraryHeaderProps = {
  readonly item: Item;
  readonly noun: string;
  readonly caption: string;
  readonly onChange: (patch: Partial<Item>) => void;
  readonly actions: ReactNode;
};

export const IconAndColour = ({
  item,
  onChange,
}: {
  readonly item: Item;
  readonly onChange: LibraryHeaderProps["onChange"];
}) => (
  <>
    <SwatchPicker
      label="Icon"
      swatches={iconSwatches(item)}
      value={item.icon}
      onValueChange={(icon) => onChange({ icon })}
    />
    <SwatchPicker
      label="Colour"
      swatches={colorSwatches}
      value={item.color}
      onValueChange={(color) => onChange({ color })}
    />
  </>
);

export const LibraryHeader = ({ item, noun, caption, onChange, actions }: LibraryHeaderProps) => (
  <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
    <Popover
      title="Icon and colour"
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Change ${noun} icon and colour`}>
          {libraryIcon(item, "lg")}
        </Button>
      }
    >
      <IconAndColour item={item} onChange={onChange} />
    </Popover>
    <InlineTitle value={item.name} editLabel={`Rename ${noun}`} onCommit={(name) => onChange({ name })} />
    <span className="text-small text-muted-foreground tabular-nums">{caption}</span>
    <span className="flex-1" />
    <span className="flex items-center gap-2">{actions}</span>
  </header>
);
