import type { PlatformDB } from '../db.js';

/**
 * Support pages a transaction decided on, logged only after it commits: a
 * rollback pages nothing, and a retry of a change that did not land pages it
 * then, once.
 */
export type SupportPages = Array<() => void>;

/** Runs `fn` in one transaction and logs the support pages it queued once that commits. */
export async function transactionWithPages<T>(
  db: PlatformDB,
  fn: (trx: PlatformDB, pages: SupportPages) => Promise<T>,
): Promise<T> {
  let pages: SupportPages = [];
  const result = await db.transaction((trx) => {
    // An attempt that is run again starts with none.
    pages = [];
    return fn(trx, pages);
  });
  for (const page of pages) page();
  return result;
}
