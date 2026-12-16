import type { CSSProperties } from "react";

/** Shared, token-only styles. No colour literal may appear in this package (see lint/no-hex.ts). */
export const surface: CSSProperties = {
  background: "var(--s1)",
  border: "1px solid var(--ln)",
  borderRadius: "var(--r3)",
  padding: "calc(var(--space) * 2.5)",
  color: "var(--tx)",
  boxSizing: "border-box",
  minWidth: 0,
};

export const label: CSSProperties = { color: "var(--mu)", fontSize: 13, lineHeight: 1.4, margin: 0 };

export const figure: CSSProperties = { color: "var(--tx)", fontSize: 32, fontWeight: 300, lineHeight: 1.1, margin: 0 };

export const quiet: CSSProperties = { color: "var(--mu)", fontSize: 14, lineHeight: 1.5, margin: 0 };

export const rowButton: CSSProperties = {
  display: "flex",
  alignItems: "center",
  width: "100%",
  minHeight: 44,
  gap: "var(--space)",
  padding: "0 calc(var(--space) * 1.5)",
  background: "transparent",
  border: 0,
  borderRadius: "var(--r2)",
  color: "inherit",
  font: "inherit",
  textAlign: "start",
  cursor: "pointer",
};

/** A filled button in the theme's text colour, at least 44 px tall. */
export const solidButton: CSSProperties = {
  minHeight: 44,
  padding: "0 calc(var(--space) * 2)",
  borderRadius: "var(--r2)",
  border: 0,
  background: "var(--tx)",
  color: "var(--bg)",
  font: "inherit",
  fontSize: 14,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

export function gap(size: "sm" | "md" | "lg"): string {
  return { sm: "var(--space)", md: "calc(var(--space) * 2)", lg: "calc(var(--space) * 3)" }[size];
}
