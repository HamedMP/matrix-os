/** Small readers for bound values. Bound data is untrusted: every reader checks its type and caps length. */

/** The six categorical theme colours, in order. */
export const SERIES_COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"] as const;

export function colorAt(index: number): string {
  return SERIES_COLORS[((index % SERIES_COLORS.length) + SERIES_COLORS.length) % SERIES_COLORS.length]!;
}

/** A stable colour for a name, so the same person or group keeps its colour across blocks. */
export function colorFor(name: string): string {
  let hash = 0;
  for (const char of name.slice(0, 64)) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return colorAt(Math.abs(hash));
}

export function text(value: unknown, max = 200): string {
  if (typeof value === "string") return value.slice(0, max);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function initial(name: string): string {
  return (name.trim().slice(0, 1) || "?").toUpperCase();
}

/** Only web addresses become links; anything else is shown as text. */
export function webAddress(value: string): { href: string; shown: string } | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return { href: url.href.replace(/\/$/, ""), shown: `${url.host}${url.pathname === "/" ? "" : url.pathname}` };
}
