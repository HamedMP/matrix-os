import type { ReactNode } from "react";

/** Leave room for complete words while keeping the label inside the desktop tile. */
export function DesktopIconLabel({ children }: { children: ReactNode }) {
  return (
    <span
      data-desktop-icon-label
      className="line-clamp-2 w-[76px] shrink-0 text-ellipsis text-center text-[11px] leading-4 font-medium [overflow-wrap:normal] [[data-theme=dark]_&]:[text-shadow:0_1px_2px_rgba(0,0,0,0.8)]"
      style={{ color: "var(--text-primary)" }}
    >
      {children}
    </span>
  );
}
