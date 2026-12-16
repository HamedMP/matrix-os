/**
 * Server-side source transforms and field projection (spec 2797 → Data layer
 * → Source rules). Transforms run here, never in the browser, so a view never
 * pulls 10,000 rows to draw 6 bars; no transform reads more than 10,000 rows.
 * `boundFields` finds the fields a view's bindings and their blocks name, and
 * `projectBound` drops every other field before data leaves the gateway.
 */
import {
  BLACKBOARD_LIMITS,
  parseExpression,
  type BlackboardView,
  type Source,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";
import { BUILT_IN_MANIFESTS } from "@matrix-os/blocks/manifests";

export type Row = Record<string, unknown>;
type TransformStep = Extract<Source, { from: string }>["transform"][number];

const MAX_ROWS = BLACKBOARD_LIMITS.maxTransformRows;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TEMPLATE_SLOT = /\{\{\s*([^{}]{1,1024}?)\s*\}\}/g;
/** Pipes whose first argument names a field (`sum:amount`, `sort:-date`, `filter:status=open`). */
const FIELD_PIPES = new Set(["sum", "avg", "min", "max", "pick", "sort", "filter"]);
/** Pipes after which a binding still hands its block the source's rows, or one of them. */
const ROW_PIPES = new Set(["filter", "sort", "limit", "default", "first", "last"]);
/** Template roots that are not a row's fields. */
const SCOPE_ROOTS = new Set(["state", "params", "row", "item", "event", "data", "props"]);
/** Props holding owner-facing copy (`label: "Apps"`), per block type: text, never a field name. */
const BUILT_IN_COPY = new Map(BUILT_IN_MANIFESTS.map((manifest) => [manifest.type, new Set(manifest.copy ?? [])]));
export type CopyProps = (type: string) => ReadonlySet<string> | undefined;

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function bucketKey(value: unknown, unit: "day" | "week" | "month"): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const time = typeof value === "number" ? value : Date.parse(value);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  if (unit === "week") date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  const day = date.toISOString().slice(0, 10);
  return unit === "month" ? day.slice(0, 7) : day;
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left ?? "").localeCompare(String(right ?? ""));
}

function group(rows: Row[], step: Extract<TransformStep, { groupBy: string }>): Row[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = String(row[step.groupBy] ?? "");
    const members = groups.get(key);
    if (members) members.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.entries()].map(([key, members]) => {
    const out: Row = { [step.groupBy]: key };
    if (step.sum) out[step.sum] = members.reduce((total, row) => total + numberOf(row[step.sum!]), 0);
    if (step.avg) out[step.avg] = members.reduce((total, row) => total + numberOf(row[step.avg!]), 0) / members.length;
    if (step.min) out[step.min] = Math.min(...members.map((row) => numberOf(row[step.min!])));
    if (step.max) out[step.max] = Math.max(...members.map((row) => numberOf(row[step.max!])));
    if (step.count) out.count = members.length;
    return out;
  });
}

/**
 * Applies a derived source's steps. `lookup` gives the rows of another source
 * for `join`, or null when it has none.
 */
export function applyTransforms(input: readonly Row[], steps: readonly TransformStep[], lookup: (source: string) => Row[] | null = () => null): Row[] {
  let rows = input.slice(0, MAX_ROWS);
  for (const step of steps) {
    if ("groupBy" in step) rows = group(rows, step);
    else if ("sort" in step) {
      const descending = step.sort.startsWith("-");
      const field = descending ? step.sort.slice(1) : step.sort;
      rows = [...rows].sort((a, b) => (descending ? -1 : 1) * compare(a[field], b[field]));
    } else if ("limit" in step) rows = rows.slice(0, step.limit);
    else if ("filter" in step) rows = rows.filter((row) => row[step.filter.field] === step.filter.eq);
    else if ("pick" in step) rows = rows.map((row) => Object.fromEntries(step.pick.map((field) => [field, row[field] ?? null])));
    else if ("bucket" in step) {
      const counts = new Map<string, number>();
      for (const row of rows) {
        const key = bucketKey(row[step.bucket.field], step.bucket.unit);
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      rows = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count }));
    } else if ("join" in step) {
      const other = new Map<string, Row>();
      for (const row of (lookup(step.join.source) ?? []).slice(0, MAX_ROWS)) {
        const key = String(row[step.join.on] ?? "");
        if (!other.has(key)) other.set(key, row);
      }
      rows = rows.map((row) => ({ ...other.get(String(row[step.join.on] ?? "")), ...row }));
    }
  }
  return rows.slice(0, MAX_ROWS);
}

/**
 * Field names an expression names past its source: `spend.total`, `sum:amount`,
 * `bucket:day,date`. `rows` when it hands the block the source's rows, or one
 * row, whose fields the block itself reads.
 */
export function expressionFields(source: string): { root: string; fields: string[]; rows: boolean } | null {
  const parsed = parseExpression(source);
  if (!parsed.ok) return null;
  const [root, ...path] = parsed.expression.path;
  if (!root) return null;
  const fields: string[] = [];
  if (path[0] && FIELD.test(path[0])) fields.push(path[0]);
  for (const pipe of parsed.expression.pipes) {
    const arg = pipe.name === "bucket" ? pipe.args[1] : FIELD_PIPES.has(pipe.name) ? pipe.args[0] : undefined;
    const field = arg?.replace(/^-/, "").split("=")[0]?.trim();
    if (field && FIELD.test(field)) fields.push(field);
  }
  return { root, fields, rows: path.length === 0 && parsed.expression.pipes.every((pipe) => ROW_PIPES.has(pipe.name)) };
}

function slotFields(text: string, bare: boolean): string[] {
  const fields: string[] = [];
  for (const [, slot] of text.matchAll(TEMPLATE_SLOT)) {
    const parsed = slot ? parseExpression(slot) : null;
    const path = parsed?.ok ? parsed.expression.path : [];
    if ((path[0] === "row" || path[0] === "item") && path[1] && FIELD.test(path[1])) fields.push(path[1]);
    else if (bare && path.length === 1 && path[0] && !SCOPE_ROOTS.has(path[0]) && FIELD.test(path[0])) fields.push(path[0]);
  }
  return fields;
}

/** Strings anywhere in `value`, and each `field` entry (table columns), bounded. */
function visit(value: unknown, onText: (text: string) => void, onField: (field: string) => void): void {
  const stack: unknown[] = [value];
  let budget = 2_000;
  while (stack.length > 0 && budget-- > 0) {
    const item = stack.pop();
    if (typeof item === "string") onText(item);
    else if (Array.isArray(item)) stack.push(...item);
    else if (item && typeof item === "object") {
      const field = (item as Record<string, unknown>).field;
      if (typeof field === "string" && FIELD.test(field)) onField(field);
      stack.push(...Object.values(item));
    }
  }
}

/**
 * Fields a block names: its top-level text props other than copy
 * (`label: "category"` on a chart, never `label: "Apps"` on a grid), every
 * `field` inside a prop (table columns), and `{{ row.id }}` slots in its props.
 * `extra` are the fields its actions read (`{{ slug }}`, `{{ row.id }}`): they
 * are kept when the block names fields, but never narrow a block that names
 * none. Over-including a name is harmless; it only keeps that field.
 */
export function nodeFields(node: ViewNode, copyProps: CopyProps = (type) => BUILT_IN_COPY.get(type)): { named: string[]; extra: string[] } {
  const named: string[] = [];
  const extra: string[] = [];
  const copy = copyProps(node.type);
  for (const [key, value] of Object.entries(node.props ?? {})) {
    if (typeof value === "string" && FIELD.test(value) && !copy?.has(key)) named.push(value);
  }
  visit(node.props, (text) => named.push(...slotFields(text, false)), (field) => named.push(field));
  visit(node.actions, (text) => extra.push(...slotFields(text, true)), () => undefined);
  return { named, extra };
}

/**
 * For each bound source, the fields its result may carry, or `"all"` when a
 * block takes the source whole and names no field. Unbound sources are absent.
 */
export function boundFields(view: Pick<BlackboardView, "root" | "sources">, copyProps?: CopyProps): Map<string, Set<string> | "all"> {
  const bound = new Map<string, Set<string> | "all">();
  const add = (source: string, fields: string[]) => {
    const current = bound.get(source);
    if (current === "all") return;
    const next = current ?? new Set<string>();
    for (const field of fields) next.add(field);
    bound.set(source, next);
  };
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const { named, extra } = nodeFields(node, copyProps);
    for (const expression of Object.values(node.bind ?? {})) {
      const used = expressionFields(expression);
      if (!used || !Object.hasOwn(view.sources ?? {}, used.root)) continue;
      if (used.rows && named.length === 0) bound.set(used.root, "all");
      else add(used.root, used.rows ? [...used.fields, ...named, ...extra] : used.fields);
    }
    stack.push(...(node.children ?? []));
  }
  return bound;
}

function pick(value: Row, fields: Set<string>): Row {
  const out: Row = {};
  for (const field of fields) if (Object.hasOwn(value, field)) out[field] = value[field];
  return out;
}

/** Keeps only `fields` of each row, or of a record. Scalars pass as they are. */
export function projectBound(data: unknown, fields: Set<string> | "all" | undefined): unknown {
  if (fields === "all") return data;
  const keep = fields ?? new Set<string>();
  if (Array.isArray(data)) return data.map((row) => (row && typeof row === "object" && !Array.isArray(row) ? pick(row as Row, keep) : row));
  if (data && typeof data === "object") return pick(data as Row, keep);
  return data;
}
