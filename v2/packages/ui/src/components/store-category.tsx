import type { ReactNode } from "react";

import { Button } from "./button";

export const StoreCategory = ({
  label,
  icon,
  onClick,
}: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
}) => (
  <Button
    title={`${label} · ↵`}
    onClick={onClick}
    className="grid h-23.5 w-full content-center gap-2 rounded-lg [&_svg]:mx-auto [&_svg]:size-7"
  >
    {icon}
    {label}
  </Button>
);
