import { evaluateExpression } from "@matrix-os/contracts/blackboard";
import { z } from "zod/v4";

/** A display pipe such as `currency:EUR`, `date:MMM d` or `number:1`. */
export const FormatSchema = z.string().regex(/^[a-z]+(:[^|{}]{1,40})?$/).max(48);

export const FieldSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);

/**
 * Formats a bound value with the same pipes the gateway uses. Unknown or
 * failing formats fall back to the plain value, never to an invented one.
 */
export function formatValue(value: unknown, format: string | undefined, options: { locale: string; timeZone: string }): string {
  if (value === null || value === undefined) return "";
  if (format) {
    const formatted = evaluateExpression(`value | ${format}`, { data: { value }, locale: options.locale, timeZone: options.timeZone });
    if (typeof formatted === "string") return formatted;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

export function rowsOf(value: unknown, max: number): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, max).filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null && !Array.isArray(row));
}

export function rowKey(row: Record<string, unknown>, index: number): string {
  const id = row.id;
  return typeof id === "string" || typeof id === "number" ? String(id) : `row-${index}`;
}
