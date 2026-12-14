import { IconButton } from "@mos/ui/components/icon-button";
import { Pencil } from "lucide-react";
import { useRef, type ReactNode } from "react";

import type { Draft } from "./edit-rules";
import { libraryIcon } from "./icons";

type LibraryHeaderProps = {
  readonly item: Draft;
  readonly noun: "project" | "Space";
  readonly caption: string;
  readonly onEdit: (anchor: Element) => void;
  readonly actions: ReactNode;
};

export const LibraryHeader = ({ item, noun, caption, onEdit, actions }: LibraryHeaderProps) => {
  const pencil = useRef<HTMLSpanElement>(null);
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="flex min-w-0 items-center gap-2">
        {libraryIcon(item, "lg")}
        <h1 className="truncate text-title">{item.name}</h1>
        <span ref={pencil} className="flex">
          <IconButton
            size="sm"
            label={`Edit ${noun}`}
            icon={<Pencil />}
            onClick={() => {
              if (pencil.current) onEdit(pencil.current);
            }}
          />
        </span>
      </span>
      <span className="text-small text-muted-foreground tabular-nums">{caption}</span>
      <span className="flex-1" />
      <span className="flex items-center gap-2">{actions}</span>
    </header>
  );
};
