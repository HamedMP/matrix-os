import { PanelsTopLeft } from "lucide-react";

export const NothingOpen = () => (
  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
    <PanelsTopLeft className="size-6 text-muted-foreground" aria-hidden="true" />
    <h1 className="text-heading text-balance">Nothing open</h1>
    <p className="max-w-80 text-muted-foreground">Choose a computer in the sidebar to open it here.</p>
  </div>
);
