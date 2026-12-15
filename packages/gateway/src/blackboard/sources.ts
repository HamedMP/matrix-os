/**
 * Blackboard-owned data sources (spec 2797 → Data layer; slice decision: the
 * App OS runtime is not on main, so sources are served here with App OS-style
 * names). Each operation reads one fixed gateway route in-process, with the
 * caller's own credentials, so the route's auth and owner scoping apply as-is.
 * Results keep only flat fields (no nested objects, no secret-looking keys),
 * are capped, and a failing source is isolated from the others.
 */
import type { BlackboardView, Source } from "@matrix-os/contracts/blackboard";

export const MAX_SOURCE_ROWS = 500;
const MAX_FIELDS = 40;
const MAX_STRING = 500;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const SECRET_KEY = /token|secret|password|credential|api[_-]?key|cookie|authorization/i;

export interface SourceOperation {
  path: string;
  /** Where the rows sit in the route's JSON: the array itself, or the first of these keys holding one. */
  arrayKeys: readonly string[];
  summary: string;
}

export const BLACKBOARD_SOURCE_OPS: Readonly<Record<string, SourceOperation>> = Object.freeze({
  "apps.list": { path: "/api/apps", arrayKeys: ["apps"], summary: "Installed apps: slug, name, icon, category" },
  "chats.list": { path: "/api/chats?limit=50", arrayKeys: ["chats", "items"], summary: "Recent chats: id, title, status, updatedAt" },
  "agents.list": { path: "/api/agents", arrayKeys: ["agents"], summary: "Coding agents on this computer and whether each is installed" },
  "usage.summary": { path: "/api/ai-usage", arrayKeys: ["days", "entries", "items", "rows", "usage"], summary: "AI usage over time: date, amount, kind" },
});

export type SourceResult = { rows: Record<string, unknown>[] } | { error: "unavailable" };
export type FetchInternal = (path: string) => Promise<Response>;

function flatRow(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (Object.keys(row).length >= MAX_FIELDS || SECRET_KEY.test(key)) continue;
    if (typeof field === "string") row[key] = field.slice(0, MAX_STRING);
    else if (typeof field === "number" || typeof field === "boolean" || field === null) row[key] = field;
  }
  return row;
}

function rowsFrom(json: unknown, keys: readonly string[]): Record<string, unknown>[] | null {
  let list: unknown = null;
  if (Array.isArray(json)) list = json;
  else if (json && typeof json === "object") {
    const key = keys.find((candidate) => Array.isArray((json as Record<string, unknown>)[candidate]));
    if (key) list = (json as Record<string, unknown>)[key];
  }
  if (!Array.isArray(list)) return null;
  return list.slice(0, MAX_SOURCE_ROWS).map(flatRow).filter((row): row is Record<string, unknown> => row !== null);
}

async function readOperation(op: SourceOperation, fetchInternal: FetchInternal): Promise<SourceResult> {
  const response = await fetchInternal(op.path);
  if (!response.ok) throw new Error(`Source route answered ${response.status}`);
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) throw new Error("Source response too large");
  const rows = rowsFrom(JSON.parse(text), op.arrayKeys);
  if (!rows) throw new Error("Source response has no rows");
  return { rows };
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

type TransformStep = Extract<Source, { from: string }>["transform"][number];

function dayOf(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const time = typeof value === "number" ? value : Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
}

/** Runs a derived source's transform steps over rows (spec → Source rules → Transforms). */
export function applyTransforms(input: Record<string, unknown>[], steps: readonly TransformStep[]): Record<string, unknown>[] {
  let rows = input.slice(0, 10_000);
  for (const step of steps) {
    if ("groupBy" in step) {
      const groups = new Map<string, Record<string, unknown>[]>();
      for (const row of rows) {
        const key = String(row[step.groupBy] ?? "");
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      rows = [...groups.entries()].map(([key, members]) => {
        const out: Record<string, unknown> = { [step.groupBy]: key };
        if (step.count) out.count = members.length;
        if (step.sum) out[step.sum] = members.reduce((total, row) => total + numberOf(row[step.sum!]), 0);
        if (step.avg) out[step.avg] = members.reduce((total, row) => total + numberOf(row[step.avg!]), 0) / members.length;
        if (step.min) out[step.min] = Math.min(...members.map((row) => numberOf(row[step.min!])));
        if (step.max) out[step.max] = Math.max(...members.map((row) => numberOf(row[step.max!])));
        return out;
      });
    } else if ("sort" in step) {
      const descending = step.sort.startsWith("-");
      const field = descending ? step.sort.slice(1) : step.sort;
      rows = [...rows].sort((a, b) => {
        const left = a[field];
        const right = b[field];
        const order = typeof left === "number" && typeof right === "number" ? left - right : String(left ?? "").localeCompare(String(right ?? ""));
        return descending ? -order : order;
      });
    } else if ("limit" in step) {
      rows = rows.slice(0, step.limit);
    } else if ("filter" in step) {
      rows = rows.filter((row) => row[step.filter.field] === step.filter.eq);
    } else if ("pick" in step) {
      rows = rows.map((row) => Object.fromEntries(step.pick.map((field) => [field, row[field] ?? null])));
    } else if ("bucket" in step) {
      const counts = new Map<string, number>();
      for (const row of rows) {
        const day = dayOf(row[step.bucket.field]);
        const key = day && step.bucket.unit === "month" ? day.slice(0, 7) : day;
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      rows = [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count }));
    }
  }
  return rows;
}

/** Resolves every source of a view. Operation sources run once each; derived sources reuse them. */
export async function resolveViewSources(view: BlackboardView, fetchInternal: FetchInternal): Promise<Record<string, SourceResult>> {
  const results: Record<string, SourceResult> = {};
  const sources = view.sources ?? {};
  const resolving = new Map<string, Promise<SourceResult>>();

  const resolve = (name: string, depth = 0): Promise<SourceResult> => {
    const existing = resolving.get(name);
    if (existing) return existing;
    const source = sources[name];
    const pending = (async (): Promise<SourceResult> => {
      if (!source || depth > 12) return { error: "unavailable" };
      if ("op" in source) {
        const op = Object.hasOwn(BLACKBOARD_SOURCE_OPS, source.op) ? BLACKBOARD_SOURCE_OPS[source.op] : undefined;
        if (!op) return { error: "unavailable" };
        try {
          return await readOperation(op, fetchInternal);
        } catch (error) {
          console.warn("[blackboard/sources] source failed:", source.op, error instanceof Error ? error.name : "unknown");
          return { error: "unavailable" };
        }
      }
      const base = await resolve(source.from, depth + 1);
      return "rows" in base ? { rows: applyTransforms(base.rows, source.transform) } : base;
    })();
    resolving.set(name, pending);
    return pending;
  };

  for (const name of Object.keys(sources)) results[name] = await resolve(name);
  return results;
}

/** A few rows from every operation, for the compose prompt. Failures give an empty sample. */
export async function sampleSources(fetchInternal: FetchInternal, perOp = 3): Promise<Record<string, Record<string, unknown>[]>> {
  const entries = await Promise.all(Object.entries(BLACKBOARD_SOURCE_OPS).map(async ([name, op]) => {
    try {
      const result = await readOperation(op, fetchInternal);
      return [name, "rows" in result ? result.rows.slice(0, perOp) : []] as const;
    } catch (error) {
      console.warn("[blackboard/sources] sample failed:", name, error instanceof Error ? error.name : "unknown");
      return [name, []] as const;
    }
  }));
  return Object.fromEntries(entries);
}
