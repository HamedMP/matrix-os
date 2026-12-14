import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type AppTileProps = {
  readonly icon: ReactNode;
  readonly size: "window" | "dock" | "desktop" | "launcher";
};

const sizes = {
  window: "size-4",
  dock: "size-11",
  desktop: "size-13",
  launcher: "size-16",
} as const;

const AppTile = ({ icon, size }: AppTileProps) => (
  <span aria-hidden="true" className={cn("grid shrink-0 place-items-center [&>*]:size-full", sizes[size])}>
    {icon}
  </span>
);

export { AppTile };
