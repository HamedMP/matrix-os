/**
 * `db.find`, `db.count`, `db.insert`, `db.update` and `db.delete` (spec 2797 →
 * Operations to add), backed by the app table query engine in
 * `app-db-query.ts`, the same one the app bridge uses. A view may only name
 * tables of the apps in its own `apps` list (spec → Source rules): the list is
 * read from the stored view on every call, so an action cannot reach a table a
 * source could not. Table and column names are checked by the contract and
 * again by the engine; values are bound parameters.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import type { QueryEngine } from "../../app-db-query.js";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { OpError, type CallHandler, type OpContext } from "./types.js";

export type DbPort = Pick<QueryEngine, "find" | "count" | "insert" | "update" | "delete">;
export interface ViewAppsPort {
  getView(ownerId: string, viewId: string): Promise<{ view: Pick<BlackboardView, "apps"> }>;
}

const DEFAULT_LIMIT = 500;

/** Postgres values a view can draw: dates become ISO text, big integers numbers when safe. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
  return value;
}

function plainRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, plain(value)]));
}

/** The engine reports a bad name or value with a message starting "Invalid". */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Invalid ")) throw new OpError("invalid_request");
    throw error;
  }
}

export function dbOperations(port: DbPort | undefined, views: ViewAppsPort | undefined): Record<string, CallHandler> {
  const engine = async (ctx: OpContext, app: string): Promise<DbPort> => {
    if (!port || !views) throw new OpError("unavailable");
    const { view } = await views.getView(ctx.principal.userId, ctx.viewId);
    if (!(view.apps ?? []).includes(app)) throw new OpError("denied");
    return port;
  };
  return {
    "db.find": {
      kind: "call",
      run: async (input: AppOsInput<"db.find">, ctx) => {
        const db = await engine(ctx, input.app);
        const limit = input.limit ?? DEFAULT_LIMIT;
        const rows = await guarded(() => db.find(input.app, input.table, {
          ...(input.where ? { filter: input.where } : {}),
          ...(input.orderBy ? { orderBy: input.orderBy } : {}),
          limit,
          ...(input.offset === undefined ? {} : { offset: input.offset }),
        }));
        return rows.slice(0, limit).map(plainRow);
      },
    },
    "db.count": {
      kind: "call",
      run: async (input: AppOsInput<"db.count">, ctx) => {
        const db = await engine(ctx, input.app);
        return guarded(() => db.count(input.app, input.table, input.where));
      },
    },
    "db.insert": {
      kind: "call",
      run: async (input: AppOsInput<"db.insert">, ctx) => {
        const db = await engine(ctx, input.app);
        const inserted = await guarded(() => db.insert(input.app, input.table, input.data));
        return { id: String(inserted.id) };
      },
    },
    "db.update": {
      kind: "call",
      run: async (input: AppOsInput<"db.update">, ctx) => {
        const db = await engine(ctx, input.app);
        await guarded(() => db.update(input.app, input.table, input.id, input.data));
        return { ok: true };
      },
    },
    "db.delete": {
      kind: "call",
      run: async (input: AppOsInput<"db.delete">, ctx) => {
        const db = await engine(ctx, input.app);
        await guarded(() => db.delete(input.app, input.table, input.id));
        return { ok: true };
      },
    },
  };
}
