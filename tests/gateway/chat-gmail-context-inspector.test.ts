import { afterEach, describe, expect, it } from 'vitest';
import { createChatGmailContextInspector } from '../../packages/gateway/src/google-data/runtime/chat-context-inspector.js';
import { createGoogleContextStore } from '../../packages/gateway/src/google-data/runtime/contexts.js';
import { createAuthorityFixture } from './google-data/fixture-db.js';

let db: Awaited<ReturnType<typeof createAuthorityFixture>>['db'] | undefined;
afterEach(async () => { await db?.destroy(); db = undefined; });

describe('chat Gmail context inspector', () => {
  it('treats a database that never recorded Gmail context as ordinary, without migrating it', async () => {
    ({ db } = await createAuthorityFixture());
    const inspect = createChatGmailContextInspector(db.sql);
    expect(await inspect('user_owner', 'chat_one', new AbortController().signal)).toBeNull();
    const created = await db.sql.selectFrom('information_schema.tables' as never).select('table_name' as never)
      .where('table_name' as never, '=', 'google_context_markers' as never).execute();
    expect(created).toHaveLength(0);
  });
  it('reads the stored context once the table exists, and honors cancellation', async () => {
    ({ db } = await createAuthorityFixture());
    await createGoogleContextStore(db.sql).migrate();
    const inspect = createChatGmailContextInspector(db.sql);
    expect(await inspect('user_owner', 'chat_one', new AbortController().signal)).toBeNull();
    const controller = new AbortController(); controller.abort();
    await expect(inspect('user_owner', 'chat_one', controller.signal)).rejects.toThrow();
  });
});
