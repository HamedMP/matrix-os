/**
 * Blackboard expressions (spec 2797 → Expressions): a path followed by pipes.
 * No JavaScript and no function calls. The gateway and the shell share this
 * one parser and evaluator. Evaluation is bounded by a step budget, a time
 * budget and the transform row cap; any failure returns `null`, which a block
 * draws as its empty state.
 */
import { BLACKBOARD_LIMITS } from "#blackboard/limits";
import {
  formatAgo,
  formatCurrency,
  formatDate,
  formatNumber,
  formatPercent,
  isoDay,
  toTimestamp,
  type FormatContext,
} from "#blackboard/expr-format";

export interface ExpressionPipe {
  name: PipeName;
  args: string[];
}

export interface Expression {
  path: string[];
  pipes: ExpressionPipe[];
}

export type ParseResult = { ok: true; expression: Expression } | { ok: false; error: string };

export interface ExpressionScope extends Partial<FormatContext> {
  data: Record<string, unknown>;
  /** Injectable clock in milliseconds, for the time budget. Defaults to `performance.now`. */
  clock?: () => number;
}

const PIPE_ARITY = {
  count: [0, 0],
  sum: [1, 1],
  avg: [1, 1],
  min: [1, 1],
  max: [1, 1],
  first: [0, 0],
  last: [0, 0],
  pick: [1, 1],
  filter: [1, 1],
  sort: [1, 1],
  limit: [1, 1],
  bucket: [2, 2],
  date: [1, 1],
  currency: [1, 1],
  number: [0, 1],
  percent: [0, 1],
  ago: [0, 0],
  plural: [2, 2],
  default: [1, 1],
} as const satisfies Record<string, readonly [number, number]>;

export type PipeName = keyof typeof PIPE_ARITY;
export const EXPRESSION_PIPES = Object.freeze(Object.keys(PIPE_ARITY) as PipeName[]);

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const INDEX = /^\d{1,5}$/;
const FIELD = /^-?[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ARG = /^[^|{}()<>;`]{0,64}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BUCKET_UNITS = new Set(["day", "week", "month"]);

function validateArgs(name: PipeName, args: string[]): string | null {
  if (!args.every((arg) => ARG.test(arg))) return `invalid argument for ${name}`;
  switch (name) {
    case "sum": case "avg": case "min": case "max": case "pick":
      return FIELD.test(args[0]!) && !args[0]!.startsWith("-") ? null : `invalid field for ${name}`;
    case "sort":
      return FIELD.test(args[0]!) ? null : "invalid field for sort";
    case "filter": {
      const [field] = args[0]!.split("=", 1);
      return args[0]!.includes("=") && FIELD.test(field!) ? null : "filter needs field=value";
    }
    case "limit":
      return /^\d{1,5}$/.test(args[0]!) && Number(args[0]) <= BLACKBOARD_LIMITS.maxTransformRows ? null : "invalid limit";
    case "bucket":
      return BUCKET_UNITS.has(args[0]!) && FIELD.test(args[1]!) ? null : "bucket needs day|week|month,field";
    case "currency":
      return /^[A-Z]{3}$/.test(args[0]!) ? null : "invalid currency code";
    case "number": case "percent":
      return args.length === 0 || /^[0-6]$/.test(args[0]!) ? null : `invalid digits for ${name}`;
    default:
      return null;
  }
}

export function parseExpression(source: string): ParseResult {
  if (typeof source !== "string" || source.length === 0) return { ok: false, error: "empty expression" };
  if (source.length > BLACKBOARD_LIMITS.exprMaxLength) return { ok: false, error: "expression too long" };
  const [head, ...rest] = source.split("|").map((segment) => segment.trim());
  const path = head!.split(".");
  if (!IDENT.test(path[0]!) || !path.slice(1).every((part) => IDENT.test(part) || INDEX.test(part))) {
    return { ok: false, error: "invalid path" };
  }
  const pipes: ExpressionPipe[] = [];
  for (const segment of rest) {
    const colon = segment.indexOf(":");
    const name = colon === -1 ? segment : segment.slice(0, colon);
    if (!Object.hasOwn(PIPE_ARITY, name)) return { ok: false, error: "unknown pipe" };
    const pipeName = name as PipeName;
    const args = colon === -1 ? [] : segment.slice(colon + 1).split(",").map((arg) => arg.trim());
    const [min, max] = PIPE_ARITY[pipeName];
    if (args.length < min || args.length > max) return { ok: false, error: `wrong arguments for ${name}` };
    const argError = validateArgs(pipeName, args);
    if (argError) return { ok: false, error: argError };
    pipes.push({ name: pipeName, args });
  }
  return { ok: true, expression: { path, pipes } };
}

/** Rows grouped by `bucket`, waiting for an aggregate pipe. */
class Groups {
  readonly groups: Array<{ key: string; rows: Record<string, unknown>[] }>;

  constructor(groups: Array<{ key: string; rows: Record<string, unknown>[] }>) {
    this.groups = groups;
  }
}

class BudgetExceeded extends Error {}

type Value = unknown;

function isRecord(value: Value): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Groups);
}

function readKey(value: Value, key: string): Value {
  if (FORBIDDEN_KEYS.has(key)) return null;
  if (Array.isArray(value) && INDEX.test(key)) return value[Number(key)] ?? null;
  if (isRecord(value) && Object.hasOwn(value, key)) return value[key] ?? null;
  return null;
}

function field(row: Value, name: string): Value {
  return isRecord(row) ? readKey(row, name) : null;
}

function numbers(rows: Value[], name: string): number[] {
  const out: number[] = [];
  for (const row of rows) {
    const value = field(row, name);
    if (typeof value === "number" && Number.isFinite(value)) out.push(value);
  }
  return out;
}

const AGGREGATES = {
  count: (rows: Value[]) => rows.length,
  sum: (rows: Value[], name: string) => numbers(rows, name).reduce((total, n) => total + n, 0),
  avg: (rows: Value[], name: string) => {
    const values = numbers(rows, name);
    return values.length === 0 ? null : values.reduce((total, n) => total + n, 0) / values.length;
  },
  min: (rows: Value[], name: string) => {
    const values = numbers(rows, name);
    return values.length === 0 ? null : Math.min(...values);
  },
  max: (rows: Value[], name: string) => {
    const values = numbers(rows, name);
    return values.length === 0 ? null : Math.max(...values);
  },
} as const;

function compare(a: Value, b: Value): number {
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function bucketKey(value: Value, unit: string, ctx: FormatContext): string | null {
  const timestamp = toTimestamp(value);
  if (timestamp === null) return null;
  if (unit === "month") return isoDay(timestamp, ctx).slice(0, 7);
  if (unit === "week") {
    const day = isoDay(timestamp, ctx);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    const monday = Date.parse(`${day}T00:00:00Z`) - ((weekday + 6) % 7) * 86_400_000;
    return new Date(monday).toISOString().slice(0, 10);
  }
  return isoDay(timestamp, ctx);
}

function applyPipe(value: Value, pipe: ExpressionPipe, ctx: FormatContext): Value {
  const [arg0 = "", arg1 = ""] = pipe.args;
  if (pipe.name === "default") return value === null || value === undefined ? arg0 : value;
  if (value === null || value === undefined) return null;

  switch (pipe.name) {
    case "count": case "sum": case "avg": case "min": case "max": {
      const aggregate = AGGREGATES[pipe.name] as (rows: Value[], name: string) => Value;
      if (value instanceof Groups) return value.groups.map((group) => ({ date: group.key, value: aggregate(group.rows, arg0) }));
      return Array.isArray(value) ? aggregate(value, arg0) : null;
    }
    case "first": return Array.isArray(value) ? value[0] ?? null : null;
    case "last": return Array.isArray(value) ? value[value.length - 1] ?? null : null;
    case "pick":
      if (Array.isArray(value)) return value.map((row) => field(row, arg0));
      return field(value, arg0);
    case "filter": {
      if (!Array.isArray(value)) return null;
      const eq = arg0.indexOf("=");
      const name = arg0.slice(0, eq);
      const expected = arg0.slice(eq + 1);
      return value.filter((row) => {
        const actual = field(row, name);
        return actual !== null && String(actual) === expected;
      });
    }
    case "sort": {
      if (!Array.isArray(value)) return null;
      const descending = arg0.startsWith("-");
      const name = descending ? arg0.slice(1) : arg0;
      return [...value].sort((a, b) => {
        const order = compare(field(a, name), field(b, name));
        return descending && field(a, name) !== null && field(b, name) !== null ? -order : order;
      });
    }
    case "limit": return Array.isArray(value) ? value.slice(0, Number(arg0)) : null;
    case "bucket": {
      if (!Array.isArray(value)) return null;
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const row of value) {
        if (!isRecord(row)) continue;
        const key = bucketKey(row[arg1], arg0, ctx);
        if (key === null) continue;
        const list = groups.get(key) ?? [];
        list.push(row);
        groups.set(key, list);
      }
      return new Groups([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => ({ key, rows })));
    }
    case "date": return formatDate(value, arg0, ctx);
    case "currency": return formatCurrency(value, arg0, ctx);
    case "number": return formatNumber(value, Number(arg0 || 0), ctx);
    case "percent": return formatPercent(value, Number(arg0 || 0), ctx);
    case "ago": return formatAgo(value, ctx);
    case "plural":
      return typeof value === "number" ? `${value} ${value === 1 ? arg0 : arg1}` : null;
    default: return null;
  }
}

function tooManyRows(value: Value): boolean {
  return Array.isArray(value) && value.length > BLACKBOARD_LIMITS.maxTransformRows;
}


/** Evaluates a parsed expression. Returns `null` on any failure or budget breach. */
export function evaluateParsed(expression: Expression, scope: ExpressionScope): Value {
  if (expression.path.length + expression.pipes.length > BLACKBOARD_LIMITS.exprMaxSteps) return null;
  const clock = scope.clock ?? (() => performance.now());
  const started = clock();
  let setupMs = 0;
  const step = () => {
    if (clock() - started - setupMs > BLACKBOARD_LIMITS.exprMaxMillis) throw new BudgetExceeded();
  };
  const ctx: FormatContext = {
    locale: scope.locale ?? "en-US",
    timeZone: scope.timeZone ?? "UTC",
    now: scope.now ?? Date.now(),
    clock,
    onSetup: (ms) => {
      setupMs += ms;
    },
  };
  try {
    let value: Value = readKey(scope.data, expression.path[0]!);
    step();
    for (const key of expression.path.slice(1)) {
      value = readKey(value, key);
      step();
    }
    if (tooManyRows(value)) return null;
    for (const pipe of expression.pipes) {
      value = applyPipe(value, pipe, ctx);
      step();
    }
    if (value instanceof Groups) return null;
    return value ?? null;
  } catch (error) {
    if (error instanceof BudgetExceeded || error instanceof RangeError) return null;
    throw error;
  }
}

export function evaluateExpression(source: string, scope: ExpressionScope): Value {
  const parsed = parseExpression(source);
  return parsed.ok ? evaluateParsed(parsed.expression, scope) : null;
}

const TEMPLATE_SLOT = /\{\{\s*([^{}]{1,1024}?)\s*\}\}/g;

/** Fills `{{ expression }}` slots. A null slot renders as "". Returns null for an invalid template. */
export function renderTemplate(template: string, scope: ExpressionScope): string | null {
  if (template.length > BLACKBOARD_LIMITS.maxTemplateLength) return null;
  const slots = template.match(TEMPLATE_SLOT) ?? [];
  if (slots.length > BLACKBOARD_LIMITS.maxTemplateSlots) return null;
  return template.replace(TEMPLATE_SLOT, (_slot, source: string) => {
    const value = evaluateExpression(source, scope);
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    return "";
  });
}
