import type { ReactNode } from "react";

import { cn } from "../lib/utils";

type AppTileProps = {
  readonly icon: ReactNode;
  readonly size: "dock" | "desktop";
};

const AppTile = ({ icon, size }: AppTileProps) => (
  <span
    aria-hidden="true"
    className={cn(
      "grid shrink-0 place-items-center rounded-[24%] border border-border bg-card text-card-foreground shadow-xs [&_svg]:shrink-0",
      size === "dock" ? "size-11 [&_svg]:size-5.5" : "size-13 [&_svg]:size-6.5",
    )}
  >
    {icon}
  </span>
);

export { AppTile };
