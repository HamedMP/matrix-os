import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { KyselyPGlite } from 'kysely-pglite';
import { ChatRepository } from '../../packages/gateway/src/chat/repository.js';
import { registerLocalChatImports } from '../../packages/gateway/src/chat/local-import/runtime.js';
import { uploadChatGptExport } from '../../packages/sync-client/src/import/chatgpt-export-upload.js';
import { ChatGptUploadError, chatGptUploadErrorCode, runChatGptExportUpload } from '../../packages/contracts/src/growth/index.js';
import { buildZip, chatgptConversation } from '../gateway/imports/zip-fixture.js';

const OWNER = 'user_cli_owner';

/** `matrix chats import chatgpt` against the real gateway routes: upload to the computer, import, nothing left staged. */
// End to end through PGlite: slow under a loaded machine, so allow 30 s per test.
describe('ChatGPT export upload (CLI)', { timeout: 30_000 }, () => {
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

  it('imports a Claude conversations.json through the Claude route (matrix chats import claude-export)', async () => {
    const path = join(home, 'conversations.json');
    await writeFile(path, JSON.stringify([{ uuid: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', name: 'Launch', chat_messages: [
      { uuid: 'm1', sender: 'human', text: 'Hi', content: [{ type: 'text', text: 'Hi' }], created_at: '2026-11-30T10:00:00Z' },
    ] }]));
    const result = await uploadChatGptExport({ path, kind: 'claude_export', gatewayUrl: 'http://computer.test', token: 'cli-token', fetchImpl, pollMs: 20 });
    expect(result).toMatchObject({ state: 'done', imported: 1 });
    const items = (await chats.list({ type: 'personal', ownerId: OWNER }, { limit: 10 })).items;
    expect(items.map((item) => item.importSource?.harness)).toEqual(['claude_ai']);
  });

  it('reports a typed failure for a file that is not an export', async () => {
    const path = join(home, 'notes.zip');
    await writeFile(path, buildZip([{ name: 'notes.txt', data: 'hello' }]));
    const result = await uploadChatGptExport({ path, gatewayUrl: 'http://computer.test', token: 'cli-token', fetchImpl, pollMs: 20 });
    expect(result).toMatchObject({ state: 'failed', errorCode: 'import_invalid_archive' });
  });

  it('cancels the staged job when a part fails, and keeps only allowlisted error codes', async () => {
    const calls: string[] = [];
    const transport = {
      json: vi.fn(async (method: string, path: string) => {
        calls.push(`${method} ${path}`);
        return method === 'POST' && path === '/api/chats/imports/chatgpt' ? { jobId: 'a'.repeat(32), partBytes: 4, partCount: 2 } : {};
      }),
      putPart: vi.fn(async () => { throw new ChatGptUploadError('import_disk_full'); }),
    };
    const failure = await runChatGptExportUpload({ size: 8, readPart: async (start, end) => new Uint8Array(end - start), transport })
      .catch((error: unknown) => error);
    expect(chatGptUploadErrorCode(failure)).toBe('import_disk_full');
    expect(calls).toEqual(['POST /api/chats/imports/chatgpt', `DELETE /api/chats/imports/chatgpt/${'a'.repeat(32)}`]);
    expect(chatGptUploadErrorCode(new ChatGptUploadError('/home/ava/secret path'))).toBe('unavailable');
    expect(chatGptUploadErrorCode(new Error('ECONNREFUSED 10.0.0.1'))).toBe('unavailable');
  });
});
