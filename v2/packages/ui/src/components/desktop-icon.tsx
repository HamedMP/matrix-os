import type { ReactNode, Ref } from "react";

import { cn } from "../lib/utils";
import { AppTile } from "./app-tile";

type DesktopIconProps = {
  readonly ref?: Ref<HTMLButtonElement>;
  readonly label: string;
  readonly icon: ReactNode;
  readonly size?: "desktop" | "launcher";
  readonly onOpen: () => void;
};

const DesktopIcon = ({ ref, label, icon, size = "desktop", onOpen }: DesktopIconProps) => (
  <button
    ref={ref}
    type="button"
    onClick={onOpen}
    className={cn(
      "group/icon flex flex-col items-center outline-none select-none",
      size === "desktop"
        ? "w-18 gap-1.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring"
        : "w-33 gap-2.5 rounded-xl border border-transparent pt-3.5 pb-3 hover:border-border hover:bg-popover hover:shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)] focus-visible:border-border focus-visible:bg-popover focus-visible:shadow-[0_8px_24px_var(--shadow-float),0_1px_2px_var(--shadow-contact)]",
    )}
  >
    <span className="transition-transform duration-(--duration-press) ease-press group-active/icon:scale-[0.97]">
      <AppTile size={size} icon={icon} />
    </span>
    <span className="max-w-full truncate px-1 text-center text-small font-medium text-foreground">{label}</span>
  </button>
);

export { DesktopIcon };
