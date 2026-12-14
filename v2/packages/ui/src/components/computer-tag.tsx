import type { ReactNode } from "react";

type ComputerTagProps = { readonly name: string; readonly icon: ReactNode; readonly title?: string };

/** Which computer a session runs on, shown only where sessions from several computers mix. */
const ComputerTag = ({ name, icon, title }: ComputerTagProps) => (
  <span
    data-slot="computer-tag"
    title={title ?? name}
    className="inline-flex h-5 max-w-24 shrink-0 items-center gap-1 rounded-sm bg-background px-1.5 text-caption font-normal text-muted-foreground border border-border [&>[data-slot=place-icon]]:size-3 [&_svg]:size-3! [&_svg]:shrink-0"
  >
    {icon}
    <span className="truncate">{name}</span>
  </span>
);

export { ComputerTag };
