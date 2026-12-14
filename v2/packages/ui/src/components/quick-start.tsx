import type { ReactNode } from "react";

import { Kbd } from "./kbd";

type QuickStartProps = {
  readonly icon: ReactNode;
  readonly label: string;
  readonly keys: string;
  readonly onClick: () => void;
};

const QuickStart = ({ icon, label, keys, onClick }: QuickStartProps) => (
  <button
    type="button"
    title={`${label} · ${keys}`}
    aria-keyshortcuts={keys.replace("⌘", "Meta+")}
    onClick={onClick}
    className="flex h-8 min-w-0 flex-1 items-center justify-center gap-1.25 rounded-sm px-1 text-small whitespace-nowrap text-muted-foreground outline-none hover:bg-sidebar-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5 [&_svg]:shrink-0"
  >
    {icon}
    <span className="min-w-0 truncate">{label}</span>
    <Kbd className="shrink-0">{keys}</Kbd>
  </button>
);

const QuickStarts = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div
    role="group"
    aria-label={label}
    className="mt-1.25 flex shrink-0 items-center gap-0.75 border-t border-border pt-1.75 pb-0.75"
  >
    {children}
  </div>
);

export { QuickStart, QuickStarts };
