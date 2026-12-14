import { ScrollArea as Area } from "@base-ui/react/scroll-area";
import type { ReactNode } from "react";

type ScrollAreaProps = {
  readonly label: string;
  readonly children: ReactNode;
};

export const ScrollArea = ({ label, children }: ScrollAreaProps) => (
  <Area.Root className="flex min-h-0 flex-1 flex-col">
    <Area.Viewport
      role="region"
      aria-label={label}
      className="min-h-0 grow overflow-x-hidden! overscroll-contain outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring"
    >
      <Area.Content className="min-w-0!">{children}</Area.Content>
    </Area.Viewport>
    <Area.Scrollbar className="z-10 flex w-2 justify-center py-0.5 opacity-0 transition-opacity duration-150 data-hovering:opacity-100 data-scrolling:opacity-100 active:opacity-100">
      <Area.Thumb className="w-1 rounded-full bg-foreground/20 hover:bg-foreground/35 active:bg-foreground/45" />
    </Area.Scrollbar>
  </Area.Root>
);
