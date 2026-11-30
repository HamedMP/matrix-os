/**
 * Shared plumbing for the factory store: the executor (a pool or an open
 * transaction), the clock, and transaction reuse so a caller can group several
 * repository writes into one transaction with `repository.transaction(...)`.
 */
import { sql, type Transaction } from "kysely";
import { FactoryError, type FactoryErrorCode } from "@matrix-os/contracts/factory";
import type { FactoryDatabase, FactoryExecutor } from "./schema.js";

export interface FactoryStoreOptions {
  now?: () => Date;
}

export function storeError(code: FactoryErrorCode, status = 409): FactoryError {
  return new FactoryError(code, status);
}

/** Postgres unique violation (23505), optionally on a named constraint or index. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; constraint?: unknown; message?: unknown };
  if (record.code !== "23505") return false;
  if (!constraint) return true;
  return record.constraint === constraint || (typeof record.message === "string" && record.message.includes(constraint));
}

export function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function num(value: number | string | null | undefined): number {
  return value === null || value === undefined ? 0 : Number(value);
}

export abstract class FactoryStoreBase {
  protected readonly now: () => Date;

  constructor(protected readonly db: FactoryExecutor, protected readonly options: FactoryStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  /** Run `fn` in a transaction, joining the current one when this store is already bound to a transaction. */
  protected tx<T>(fn: (trx: Transaction<FactoryDatabase>) => Promise<T>): Promise<T> {
    if (this.db.isTransaction) return fn(this.db as Transaction<FactoryDatabase>);
    return this.db.transaction().execute(fn);
  }

  /** Serialize writes on one logical key inside the current transaction. */
  protected lockKey(trx: Transaction<FactoryDatabase>, key: string) {
    return sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-factory:${key}`}, 0))`.execute(trx);
  }
}
