import type { ReactNode } from "react";

import { AppTile } from "./app-tile";

type DesktopIconProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onOpen: () => void;
};

const DesktopIcon = ({ label, icon, onOpen }: DesktopIconProps) => (
  <button
    type="button"
    onClick={onOpen}
    className="group/icon flex w-20 flex-col items-center gap-1.5 rounded-md pt-1 pb-0.5 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
  >
    <span className="transition-transform duration-(--duration-press) ease-press group-active/icon:scale-[0.97]">
      <AppTile size="desktop" icon={icon} />
    </span>
    <span className="max-w-full truncate rounded-sm px-1 text-small text-foreground group-hover/icon:bg-sidebar-hover">
      {label}
    </span>
  </button>
);

export { DesktopIcon };
