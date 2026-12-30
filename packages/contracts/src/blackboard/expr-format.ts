/** Display pipes for blackboard expressions: date, currency, number, percent, ago. */

export interface FormatContext {
  locale: string;
  timeZone: string;
  now: number;
  clock: () => number;
  /** Told how long formatter construction took, so the time budget only counts data work. */
  onSetup?: (ms: number) => void;
}

type Formatter = Intl.DateTimeFormat | Intl.NumberFormat | Intl.RelativeTimeFormat;
const FORMATTER_CACHE_MAX = 64;
const formatters = new Map<string, Formatter>();

/** Intl formatters are slow to build, so they are cached; the cache is capped and evicts the oldest entry. */
function cached<T extends Formatter>(key: string, ctx: FormatContext, create: () => T): T {
  const hit = formatters.get(key);
  if (hit) return hit as T;
  const started = ctx.clock();
  const made = create();
  ctx.onSetup?.(ctx.clock() - started);
  if (formatters.size >= FORMATTER_CACHE_MAX) {
    const oldest = formatters.keys().next().value;
    if (oldest !== undefined) formatters.delete(oldest);
  }
  formatters.set(key, made);
  return made;
}

const DATE_TOKEN = /yyyy|MMM|MM|M|dd|d|EEE|HH|mm|'[^']*'|./g;

export function toTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.length <= 64) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function dateParts(timestamp: number, ctx: FormatContext): Record<string, string> {
  const formatter = cached(`parts|${ctx.locale}|${ctx.timeZone}`, ctx, () => new Intl.DateTimeFormat(ctx.locale, {
    timeZone: ctx.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }));
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(timestamp)) parts[part.type] = part.value;
  return parts;
}

/** `yyyy-mm-dd` in the context's time zone. */
export function isoDay(timestamp: number, ctx: FormatContext): string {
  const parts = dateParts(timestamp, { ...ctx, locale: "en-US" });
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function formatDate(value: unknown, pattern: string, ctx: FormatContext): string | null {
  const timestamp = toTimestamp(value);
  if (timestamp === null) return null;
  const parts = dateParts(timestamp, { ...ctx, locale: "en-US" });
  const name = (options: Intl.DateTimeFormatOptions) =>
    cached(`name|${ctx.locale}|${ctx.timeZone}|${JSON.stringify(options)}`, ctx, () =>
      new Intl.DateTimeFormat(ctx.locale, { timeZone: ctx.timeZone, ...options })).format(timestamp);
  return pattern.replace(DATE_TOKEN, (token) => {
    switch (token) {
      case "yyyy": return parts.year ?? "";
      case "MMM": return name({ month: "short" });
      case "MM": return parts.month ?? "";
      case "M": return String(Number(parts.month));
      case "dd": return parts.day ?? "";
      case "d": return String(Number(parts.day));
      case "EEE": return name({ weekday: "short" });
      case "HH": return parts.hour ?? "";
      case "mm": return parts.minute ?? "";
      default: return token.startsWith("'") ? token.slice(1, -1) : token;
    }
  });
}

export function formatCurrency(value: unknown, code: string, ctx: FormatContext): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return cached(`currency|${ctx.locale}|${code}`, ctx, () => new Intl.NumberFormat(ctx.locale, { style: "currency", currency: code })).format(value);
}

export function formatNumber(value: unknown, digits: number, ctx: FormatContext): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return cached(`number|${ctx.locale}|${digits}`, ctx, () =>
    new Intl.NumberFormat(ctx.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })).format(value);
}

export function formatPercent(value: unknown, digits: number, ctx: FormatContext): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return cached(`percent|${ctx.locale}|${digits}`, ctx, () =>
    new Intl.NumberFormat(ctx.locale, { style: "percent", maximumFractionDigits: digits })).format(value);
}

const AGO_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
  ["second", 1_000],
];

export function formatAgo(value: unknown, ctx: FormatContext): string | null {
  const timestamp = toTimestamp(value);
  if (timestamp === null) return null;
  const diff = timestamp - ctx.now;
  const formatter = cached(`ago|${ctx.locale}`, ctx, () => new Intl.RelativeTimeFormat(ctx.locale, { numeric: "always" }));
  for (const [unit, size] of AGO_UNITS) {
    if (Math.abs(diff) >= size || unit === "second") return formatter.format(Math.round(diff / size), unit);
  }
  return null;
}
