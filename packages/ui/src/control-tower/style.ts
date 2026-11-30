import type { CSSProperties } from "react";

export { focusRing, primaryButtonClass, secondaryButtonClass, tone } from "../project-board/board-style.js";

export const panelStyle: CSSProperties = {
  borderColor: "var(--border-subtle, var(--border))",
  background: "var(--bg-surface, var(--card))",
};

export const dialogStyle: CSSProperties = {
  background: "var(--bg-overlay, var(--popover, var(--matrix-card)))", color: "var(--text-primary, var(--foreground))",
  borderRadius: 20, padding: 20, border: "1px solid var(--border-subtle, var(--border))", maxWidth: 520,
};

export const fieldClass = "w-full rounded-[12px] border bg-[var(--bg-sunken,var(--muted))] px-3 py-2 text-[13px] outline-none focus:border-[var(--text-primary,var(--foreground))]";
