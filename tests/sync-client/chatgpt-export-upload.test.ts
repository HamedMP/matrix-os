import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { KyselyPGlite } from 'kysely-pglite';
import { ChatRepository } from '../../packages/gateway/src/chat/repository.js';
import { registerLocalChatImports } from '../../packages/gateway/src/chat/local-import/runtime.js';
import { uploadChatGptExport } from '../../packages/sync-client/src/import/chatgpt-export-upload.js';
import { buildZip, chatgptConversation } from '../gateway/imports/zip-fixture.js';

const OWNER = 'user_cli_owner';

/** `matrix chats import chatgpt` against the real gateway routes: upload to the computer, import, nothing left staged. */
describe('ChatGPT export upload (CLI)', () => {
  let chats: ChatRepository;
  let home: string;
  let runtime: { close(): Promise<void> };
  let app: Hono;
  let fetchImpl: typeof fetch;

  beforeEach(async () => {
    const pg = await KyselyPGlite.create();
    chats = new ChatRepository(pg.dialect);
    await chats.bootstrap();
    home = await mkdtemp(join(tmpdir(), 'cli-chatgpt-'));
    app = new Hono();
    runtime = registerLocalChatImports({
      app, repository: chats, storage: { listMultipartUploads: vi.fn(async () => []), deleteObject: vi.fn() } as never, runtimeOwnerId: OWNER,
      getPrincipal: () => ({ userId: OWNER }) as never, chatgptExports: { homePath: home, enabled: async () => true },
    });
    fetchImpl = (async (url: URL | string, init?: RequestInit) => {
      const target = new URL(String(url));
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer cli-token');
      return app.request(`${target.pathname}${target.search}`, init);
    }) as typeof fetch;
  });
  afterEach(async () => { await runtime.close(); await chats.kysely.destroy(); await rm(home, { recursive: true, force: true }); });

  it('uploads the export, waits for the import, and reports the counts', async () => {
    const path = join(home, 'export.zip');
    await writeFile(path, buildZip([{ name: 'conversations.json', data: JSON.stringify([
      chatgptConversation('6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b', [['user', 'Hello'], ['assistant', 'Hi there']]),
    ]) }]));
    const progress: string[] = [];
    const result = await uploadChatGptExport({ path, gatewayUrl: 'http://computer.test', token: 'cli-token', fetchImpl, pollMs: 20,
      onProgress: (event) => progress.push(event.phase) });
    expect(result).toMatchObject({ state: 'done', imported: 1, deduplicated: 0, failed: 0 });
    expect(progress[0]).toBe('uploading');
    expect((await chats.list({ type: 'personal', ownerId: OWNER }, { limit: 10 })).items).toHaveLength(1);
    expect(await readdir(join(home, '.cache', 'imports'))).toEqual([]);
  });

  it('reports a typed failure for a file that is not an export', async () => {
    const path = join(home, 'notes.zip');
    await writeFile(path, buildZip([{ name: 'notes.txt', data: 'hello' }]));
    const result = await uploadChatGptExport({ path, gatewayUrl: 'http://computer.test', token: 'cli-token', fetchImpl, pollMs: 20 });
    expect(result).toMatchObject({ state: 'failed', errorCode: 'import_invalid_archive' });
  });
});
