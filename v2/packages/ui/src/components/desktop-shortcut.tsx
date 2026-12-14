import type { ComponentProps, ReactNode } from "react";

import { cn } from "../lib/utils";

const sizes = { small: "size-10", medium: "size-13", large: "size-15" } as const;

type DesktopShortcutProps = Pick<ComponentProps<"button">, "onClick" | "onDoubleClick" | "onKeyDown"> & {
  readonly label: string;
  readonly icon: ReactNode;
  readonly selected: boolean;
  readonly isNew?: boolean;
  readonly photo?: boolean;
  readonly size: keyof typeof sizes;
  readonly editor?: ReactNode;
};

const DesktopShortcut = ({ label, icon, selected, isNew, photo, size, editor, ...handlers }: DesktopShortcutProps) => (
  <div className="relative flex w-full flex-col items-center">
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      aria-description={isNew ? "New" : undefined}
      aria-haspopup="menu"
      title={label}
      {...handlers}
      className="group relative flex w-full flex-col items-center gap-0.5 rounded-md px-1 pt-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid place-items-center rounded-lg [&>*]:size-full",
          sizes[size],
          selected && "bg-scrim ring-1 ring-border",
        )}
      >
        {icon}
      </span>
      {isNew ? (
        <span className="absolute top-0 right-0 rounded-full bg-primary px-1.5 text-caption text-primary-foreground">
          New
        </span>
      ) : null}
      {editor ? null : (
        <span
          className={cn(
            "line-clamp-2 max-w-full rounded-sm px-1 text-center text-small font-medium wrap-break-word",
            photo && "desktop-photo-label",
            selected && "bg-primary text-primary-foreground",
          )}
        >
          {label}
        </span>
      )}
    </button>
    {editor}
  </div>
);

export { DesktopShortcut };
