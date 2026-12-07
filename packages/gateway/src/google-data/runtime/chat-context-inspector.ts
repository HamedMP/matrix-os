import { sql, type Kysely } from 'kysely';
import { createGoogleContextStore } from './contexts.js';
import type { GoogleContext } from './contexts-contracts.js';

/** Read-only Gmail context lookup for chat dispatch, available whether or not the Google broker
 * runtime started. A database that never created the context table has recorded no Gmail data. */
export function createChatGmailContextInspector<DB>(database: Kysely<DB>) {
  const store = createGoogleContextStore(database);
  return async (ownerId: string, chatId: string, signal: AbortSignal): Promise<GoogleContext | null> => {
    signal.throwIfAborted();
    const present = (await sql<{ present: boolean }>`SELECT to_regclass('google_context_markers') IS NOT NULL AS present`.execute(database)).rows[0];
    if (!present?.present) return null;
    signal.throwIfAborted();
    return store.inspect(ownerId, chatId);
  };
}
