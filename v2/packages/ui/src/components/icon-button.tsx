import type { ReactNode } from "react";

import { Button } from "./button";
import { Tooltip } from "./tooltip";

type IconButtonProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick?: () => void;
  readonly active?: boolean;
  readonly tooltipSide?: "top" | "bottom" | "left" | "right";
  readonly size?: "sm" | "md";
};

const IconButton = ({ label, icon, onClick, active = false, tooltipSide, size = "md" }: IconButtonProps) => (
  <Tooltip label={label} {...(tooltipSide ? { side: tooltipSide } : {})}>
    <Button
      variant="ghost"
      size={size === "sm" ? "icon-sm" : "icon"}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className="text-muted-foreground aria-pressed:bg-sidebar-selected aria-pressed:text-foreground"
    >
      {icon}
    </Button>
  </Tooltip>
);

export { IconButton };
