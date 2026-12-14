import type { ReactNode } from "react";

import { StatusDot, type Status } from "./status";

type MachineChipProps = {
  readonly name: string;
  readonly icon: ReactNode;
  readonly status: Status;
};

const MachineChip = ({ name, icon, status }: MachineChipProps) => (
  <span className="flex h-5.5 shrink-0 items-center gap-1.5 rounded-full border border-border bg-background px-2 text-caption font-medium text-foreground [&>[data-slot=place-icon]]:size-3 [&_svg]:size-3! [&_svg]:shrink-0">
    <StatusDot status={status} />
    {icon}
    <span className="truncate">{name}</span>
  </span>
);

export { MachineChip };
