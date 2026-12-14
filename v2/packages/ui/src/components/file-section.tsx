import type { ReactNode } from "react";

import { cn } from "../lib/utils";

const bodies = {
  rows: "flex flex-col",
  tiles: "grid auto-rows-max grid-cols-[repeat(auto-fill,150px)] content-start gap-2.5 px-4 pt-2 pb-4",
  cards:
    "grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(280px,1fr))] content-start items-start gap-4 px-5 pt-3 pb-5",
} as const;

type FileSectionProps = {
  readonly label: string;
  readonly count: number;
  readonly layout: keyof typeof bodies;
  readonly children: ReactNode;
};

const FileSection = ({ label, count, layout, children }: FileSectionProps) => (
  <div role="group" aria-label={label} className="flex shrink-0 flex-col">
    <div
      className={cn(
        "sticky top-0 z-10 flex h-7 shrink-0 items-center gap-2 border-b border-border bg-background text-caption font-medium text-muted-foreground select-none",
        layout === "rows" ? "px-3" : layout === "tiles" ? "px-4" : "px-5",
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      <span className="text-faint-foreground tabular-nums">{count}</span>
    </div>
    <div className={bodies[layout]}>{children}</div>
  </div>
);

export { FileSection };
