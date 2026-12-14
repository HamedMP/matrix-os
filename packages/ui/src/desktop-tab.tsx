"use client";

import { cloneElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { Minimize2, X } from "lucide-react";

export type DesktopTabProps = {
  mode: "full" | "iconOnly";
  label: string;
  icon: ReactElement<{ size?: number }>;
  selected?: boolean;
  canClose?: boolean;
  onClick: () => void;
  onDoubleClick?: () => void;
  onRestore?: () => void;
  onClose?: () => void;
  children?: ReactNode;
  isLast?: boolean;
};

const tabBorderStyle = (isLast: boolean) => ({
  borderLeft: "1px solid var(--border-default, var(--border, #F3F2F2))",
  ...(isLast ? { borderRight: "1px solid var(--border-default, var(--border, #F3F2F2))" } : {}),
});

function activateFromKeyboard(event: KeyboardEvent<HTMLElement>, onClick: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    onClick();
  }
}

export function DesktopTab({
  mode,
  label,
  icon,
  selected = false,
  canClose = false,
  onClick,
  onDoubleClick,
  onRestore,
  onClose,
  children,
  isLast = false,
}: DesktopTabProps) {
  const iconElement = cloneElement(icon, { size: 14 });
  const colors = {
    background: selected ? "var(--bg-app, var(--card))" : "transparent",
    color: selected ? "var(--text-primary, var(--foreground))" : "var(--text-secondary, var(--muted-foreground))",
  };

  if (mode === "iconOnly") {
    return (
      <button
        type="button"
        role="tab"
        aria-label={label}
        aria-selected={selected}
        title={label}
        data-desktop-tab
        className="no-drag flex h-full shrink-0 items-center justify-center border-l p-3 outline-none transition-colors motion-reduce:transition-none hover:bg-[var(--bg-hover,var(--muted))] hover:text-[var(--text-primary)]"
        style={{ ...tabBorderStyle(isLast), ...colors, height: "var(--titlebar-height, 38px)" }}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {iconElement}
      </button>
    );
  }

  return (
    <div
      data-desktop-tab
      className="titlebar-drag group flex h-full min-w-[132px] max-w-[220px] shrink-0 items-center gap-2 border-l px-3 text-xs outline-none transition-colors motion-reduce:transition-none hover:bg-[var(--bg-hover,var(--muted))]"
      style={{ ...tabBorderStyle(isLast), ...colors, height: "var(--titlebar-height, 38px)" }}
    >
      <button
        type="button"
        role="tab"
        aria-label={label}
        aria-selected={selected}
        className="no-drag flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onKeyDown={(event) => activateFromKeyboard(event, onClick)}
      >
        {iconElement}
        <span className="min-w-0 flex-1 truncate">{children ?? label}</span>
      </button>
      {onRestore ? (
        <button
          type="button"
          aria-label={`Restore ${label} as window`}
          title={`Restore ${label} as window`}
          className="no-drag flex size-5 shrink-0 items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover,var(--muted))] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-current"
          onClick={(event) => {
            event.stopPropagation();
            onRestore();
          }}
        >
          <Minimize2 size={12} aria-hidden="true" />
        </button>
      ) : null}
      {canClose && onClose ? (
        <button
          type="button"
          aria-label={`Close ${label}`}
          title={`Close ${label}`}
          className="no-drag flex size-5 shrink-0 items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover,var(--muted))] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-current"
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <X size={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
