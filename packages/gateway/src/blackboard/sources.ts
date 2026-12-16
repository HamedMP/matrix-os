/**
 * Resolves a view's sources (spec 2797 → Data layer → Source rules; Failure
 * modes; Resource limits). Operation sources run through App OS
 * (`ops/index.ts`), so scopes, grants and the `apps` list apply exactly as for
 * an app. Write operations are never run as sources. Each source has its own
 * 10 s timeout, so one slow or failing source shows its block's error state
 * and the rest of the view renders. Results are cached 30 s per view and
 * input, capped at 10,000 rows, transformed here, and projected to the
 * fields the view binds before they leave the gateway.
 */
import {
  APP_OS_OPERATIONS,
  APP_OS_WRITE_OPERATIONS,
  appOsFailure,
  isAppOsOperationName,
  type AppOsFailure,
} from "@matrix-os/contracts/app-os";
import { BLACKBOARD_LIMITS, evaluateExpression, renderTemplate, type BlackboardView } from "@matrix-os/contracts/blackboard";
import type { RequestPrincipal } from "../request-principal.js";
import type { BlackboardOps } from "./ops/index.js";
import type { OpLog } from "./ops/types.js";
import { applyTransforms, boundFields, projectBound, type Row } from "./transforms.js";

export type SourceResult = { ok: true; data: unknown; truncated?: true } | AppOsFailure;

export interface SourceRequest {
  principal: RequestPrincipal;
  viewId: string;
  view: BlackboardView;
  names: readonly string[];
  /** Values `{{ state.x }}` and `{{ params.x }}` in source inputs read. */
  scope?: { state?: Record<string, unknown>; params?: Record<string, unknown> };
  /** Skip the cache read (live polling); the fresh result is still cached. */
  fresh?: boolean;
}

export interface SourceResolver {
  resolve(request: SourceRequest): Promise<Record<string, SourceResult>>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_ROWS = BLACKBOARD_LIMITS.maxTransformRows;
const WHOLE_SLOT = /^\{\{\s*([^{}]{1,1024}?)\s*\}\}$/;

/**
 * Per-owner LRU of raw operation results: 30 s TTL, at most 200 entries and
 * 8 MB per owner, 50 owners. `sweep()` drops expired entries; startup runs it
 * every minute and clears its timer on shutdown.
 */
export class SourceCache {
  private readonly owners = new Map<string, { bytes: number; entries: Map<string, { value: unknown; bytes: number; expires: number }> }>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxOwners: number;

  constructor(options: { ttlMs?: number; maxEntries?: number; maxBytes?: number; maxOwners?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 30_000;
    this.maxEntries = options.maxEntries ?? 200;
    this.maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
    this.maxOwners = options.maxOwners ?? 50;
  }

  get(ownerId: string, key: string): { value: unknown } | undefined {
    const owner = this.owners.get(ownerId);
    const entry = owner?.entries.get(key);
    if (!owner || !entry) return undefined;
    owner.entries.delete(key);
    if (entry.expires <= Date.now()) {
      owner.bytes -= entry.bytes;
      return undefined;
    }
    owner.entries.set(key, entry);
    return { value: entry.value };
  }

  set(ownerId: string, key: string, value: unknown): void {
    const bytes = JSON.stringify(value)?.length ?? 0;
    if (bytes > this.maxBytes) return;
    let owner = this.owners.get(ownerId);
    if (!owner) {
      if (this.owners.size >= this.maxOwners) this.owners.delete(this.owners.keys().next().value!);
      owner = { bytes: 0, entries: new Map() };
      this.owners.set(ownerId, owner);
    }
    const previous = owner.entries.get(key);
    if (previous) {
      owner.entries.delete(key);
      owner.bytes -= previous.bytes;
    }
    owner.entries.set(key, { value, bytes, expires: Date.now() + this.ttlMs });
    owner.bytes += bytes;
    while (owner.entries.size > this.maxEntries || owner.bytes > this.maxBytes) {
      const [oldest, entry] = owner.entries.entries().next().value!;
      owner.entries.delete(oldest);
      owner.bytes -= entry.bytes;
    }
  }

  sweep(): void {
    const now = Date.now();
    for (const [ownerId, owner] of this.owners) {
      for (const [key, entry] of owner.entries) {
        if (entry.expires > now) continue;
        owner.entries.delete(key);
        owner.bytes -= entry.bytes;
      }
      if (owner.entries.size === 0) this.owners.delete(ownerId);
    }
  }

  clear(): void {
    this.owners.clear();
  }
}

/** Fills `{{ }}` templates in a source's input. A whole-string slot keeps its value's type. */
export function fillTemplates(value: unknown, data: Record<string, unknown>, depth = 0): unknown {
  if (depth > 16) return null;
  if (typeof value === "string") {
    const whole = WHOLE_SLOT.exec(value);
    if (whole) return evaluateExpression(whole[1]!, { data }) ?? null;
    return value.includes("{{") ? renderTemplate(value, { data }) ?? "" : value;
  }
  if (Array.isArray(value)) return value.map((item) => fillTemplates(item, data, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillTemplates(item, data, depth + 1)]));
  }
  return value;
}

const consoleLog: OpLog = { warn: (message, detail) => console.warn(message, detail ?? "") };

export function createSourceResolver(options: {
  ops: Pick<BlackboardOps, "call" | "open">;
  cache: SourceCache;
  timeoutMs?: number;
  log?: OpLog;
}): SourceResolver {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const log = options.log ?? consoleLog;

  /** A call's result, or a stream's first event. */
  async function run(op: string, input: unknown, ctx: { principal: RequestPrincipal; viewId: string }): Promise<SourceResult> {
    if (APP_OS_OPERATIONS[op as keyof typeof APP_OS_OPERATIONS]?.kind !== "subscribe") {
      const reply = await options.ops.call(op, input, ctx);
      return reply.ok ? { ok: true, data: reply.result } : reply;
    }
    return new Promise<SourceResult>((resolve) => {
      let close: (() => void) | null = null;
      let first: SourceResult | null = null;
      const settle = (result: SourceResult) => {
        if (first) return;
        first = result;
        close?.();
        resolve(result);
      };
      options.ops.open(op, input, ctx, {
        event: (event) => settle({ ok: true, data: event }),
        close: () => settle(appOsFailure("unavailable")),
      }).then((opened) => {
        if (!opened.ok) return settle(opened);
        close = opened.close;
        if (first) opened.close();
      }, () => settle(appOsFailure("unavailable")));
    });
  }

  async function withTimeout(op: string, work: Promise<SourceResult>): Promise<SourceResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<SourceResult>((resolve) => {
      timer = setTimeout(() => {
        log.warn("[blackboard/sources] source timed out", { op });
        resolve(appOsFailure("unavailable"));
      }, timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async resolve(request) {
      const sources = request.view.sources ?? {};
      const data = { state: { ...request.view.state, ...request.scope?.state }, params: request.scope?.params ?? {} };
      const ctx = { principal: request.principal, viewId: request.viewId };
      const ownerId = request.principal.userId;
      const memo = new Map<string, Promise<SourceResult>>();

      const resolveOne = (name: string, depth: number): Promise<SourceResult> => {
        const known = memo.get(name);
        if (known) return known;
        const pending = (async (): Promise<SourceResult> => {
          const source = Object.hasOwn(sources, name) ? sources[name] : undefined;
          if (!source || depth > BLACKBOARD_LIMITS.maxDepth) return appOsFailure("not_found");
          if ("op" in source) {
            if (!isAppOsOperationName(source.op) || APP_OS_WRITE_OPERATIONS.has(source.op)) return appOsFailure("invalid_request");
            const input = fillTemplates(source.input ?? {}, data);
            const key = `${request.viewId}\0${source.op}\0${JSON.stringify(input)}`;
            const cached = request.fresh ? undefined : options.cache.get(ownerId, key);
            if (cached) return cached.value as SourceResult;
            const result = await withTimeout(source.op, run(source.op, input, ctx));
            if (!result.ok) return result;
            // A result at the cap may have been cut by its operation, so it is marked too.
            const capped: SourceResult = Array.isArray(result.data) && result.data.length >= MAX_ROWS
              ? { ok: true, data: result.data.slice(0, MAX_ROWS), truncated: true }
              : { ok: true, data: result.data };
            options.cache.set(ownerId, key, capped);
            return capped;
          }
          const base = await resolveOne(source.from, depth + 1);
          if (!base.ok) return base;
          if (!Array.isArray(base.data)) return appOsFailure("invalid_request");
          const joined = new Map<string, Row[] | null>();
          for (const step of source.transform) {
            if (!("join" in step)) continue;
            const other = await resolveOne(step.join.source, depth + 1);
            joined.set(step.join.source, other.ok && Array.isArray(other.data) ? (other.data as Row[]) : null);
          }
          const rows = applyTransforms(base.data as Row[], source.transform, (other) => joined.get(other) ?? null);
          return base.truncated ? { ok: true, data: rows, truncated: true } : { ok: true, data: rows };
        })();
        memo.set(name, pending);
        return pending;
      };

      const fields = boundFields(request.view);
      const entries = await Promise.all(request.names.map(async (name) => {
        const result = await resolveOne(name, 0);
        return [name, result.ok ? { ...result, data: projectBound(result.data, fields.get(name)) } : result] as const;
      }));
      return Object.fromEntries(entries);
    },
  };
}
