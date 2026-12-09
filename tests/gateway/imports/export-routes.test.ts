import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { KyselyPGlite } from 'kysely-pglite';
import { ChatRepository } from '../../../packages/gateway/src/chat/repository.js';
import { registerLocalChatImports } from '../../../packages/gateway/src/chat/local-import/runtime.js';
import { buildZip, chatgptConversation } from './zip-fixture.js';

const OWNER = 'user_export_owner';
const UUID_A = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const UUID_B = '7a2b3c4d-5e6f-4a70-8b8c-9d0e1f2a3b4c';

function storage() {
  return {
    headObject: vi.fn(), listMultipartUploads: vi.fn(async () => []), createMultipartUpload: vi.fn(), getPresignedPartUrl: vi.fn(),
    completeMultipartUpload: vi.fn(), abortMultipartUpload: vi.fn(), deleteObject: vi.fn(async () => {}), putObject: vi.fn(), getPresignedGetUrl: vi.fn(),
  };
}

/** Spec 2793 D2: a ChatGPT export uploads to this computer's disk and becomes private imported Chats. */
describe('ChatGPT export routes', () => {
  let chats: ChatRepository;
  let home: string;
  let r2: ReturnType<typeof storage>;
  let enabled: boolean;
  let runtime: { close(): Promise<void> };
  let app: Hono;

  beforeEach(async () => {
    const pg = await KyselyPGlite.create();
    chats = new ChatRepository(pg.dialect);
    await chats.bootstrap();
    home = await mkdtemp(join(tmpdir(), 'export-routes-'));
    r2 = storage();
    enabled = true;
    app = new Hono();
    runtime = registerLocalChatImports({
      app, repository: chats, storage: r2 as never, runtimeOwnerId: OWNER, getPrincipal: () => ({ userId: OWNER }) as never,
      chatgptExports: { homePath: home, enabled: async () => enabled },
    });
  });
  afterEach(async () => { await runtime.close(); await chats.kysely.destroy(); await rm(home, { recursive: true, force: true }); });

  const exportZip = () => buildZip([{ name: 'conversations.json', data: JSON.stringify([
    chatgptConversation(UUID_A, [['user', 'Plan a trip to Lisbon'], ['assistant', 'Day 1: Alfama']]),
    chatgptConversation(UUID_B, [['user', 'Hi'], ['assistant', 'Hello!']]),
  ]) }]);

  async function upload(bytes: Buffer, source: 'chatgpt' | 'claude' | 'gemini' = 'chatgpt'): Promise<string> {
    const begun = await app.request(`/api/chats/imports/${source}`, { method: 'POST', body: JSON.stringify({ sizeBytes: bytes.length }), headers: { 'content-type': 'application/json' } });
    expect(begun.status).toBe(201);
    const { jobId, partCount } = await begun.json() as { jobId: string; partCount: number };
    expect(partCount).toBe(1);
    expect((await app.request(`/api/chats/imports/${source}/${jobId}/parts/0`, { method: 'PUT', body: bytes })).status).toBe(200);
    expect((await app.request(`/api/chats/imports/${source}/${jobId}/complete`, { method: 'POST' })).status).toBe(202);
    return jobId;
  }

  async function finished(jobId: string, source: 'chatgpt' | 'claude' | 'gemini' = 'chatgpt') {
    let body: Record<string, unknown> = {};
    await vi.waitFor(async () => {
      body = await (await app.request(`/api/chats/imports/${source}/${jobId}`)).json() as Record<string, unknown>;
      expect(body.state).toBe('done');
    }, { timeout: 10_000 });
    return body;
  }

  it('imports every conversation as a private Chat, never touches the object store, and removes the staged files', async () => {
    const jobId = await upload(exportZip());
    expect(await finished(jobId)).toMatchObject({ imported: 2, deduplicated: 0, failed: 0 });
    const list = await chats.list({ type: 'personal', ownerId: OWNER }, { limit: 10 });
    expect(list.items.map((item) => item.chat.title).sort()).toEqual([`Chat ${UUID_A}`, `Chat ${UUID_B}`]);
    for (const call of Object.values(r2)) expect(call).not.toHaveBeenCalled();
    expect(await readdir(join(home, '.cache', 'imports'))).toEqual([]);
  });

  it('imports a Claude export (bare conversations.json) as Claude-sourced private Chats', async () => {
    const json = Buffer.from(JSON.stringify([{
      uuid: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', name: 'Plan the launch', created_at: '2026-11-30T10:00:00Z',
      chat_messages: [
        { uuid: 'm1', sender: 'human', text: 'Draft a launch plan', content: [{ type: 'text', text: 'Draft a launch plan' }], created_at: '2026-11-30T10:00:00Z' },
        { uuid: 'm2', sender: 'assistant', text: 'Here is the plan.', content: [{ type: 'text', text: 'Here is the plan.' }], created_at: '2026-11-30T10:00:05Z' },
      ],
    }]));
    const jobId = await upload(json, 'claude');
    expect(await finished(jobId, 'claude')).toMatchObject({ imported: 1, failed: 0 });
    const list = await chats.list({ type: 'personal', ownerId: OWNER }, { limit: 10 });
    expect(list.items.map((item) => [item.chat.title, item.importSource?.harness])).toEqual([['Plan the launch', 'claude_ai']]);
    // A ChatGPT job id is not a Claude job: each source only sees its own staged jobs.
    expect((await app.request(`/api/chats/imports/chatgpt/${jobId}`)).status).toBe(404);
  });

  it('imports a Gemini Takeout as one Gemini-sourced Chat per day', async () => {
    const takeout = buildZip([{ name: 'Takeout/My Activity/Gemini Apps/MyActivity.json', data: JSON.stringify([
      { header: 'Gemini Apps', title: 'Prompted Plan a day in Lisbon', time: '2026-12-08T09:00:00.000Z', safeHtmlItem: [{ html: '<p>Morning: Alfama.</p>' }] },
      { header: 'Gemini Apps', title: 'Prompted Hello', time: '2026-12-07T20:00:00.000Z', safeHtmlItem: [{ html: '<p>Hi!</p>' }] },
    ]) }]);
    const jobId = await upload(takeout, 'gemini');
    expect(await finished(jobId, 'gemini')).toMatchObject({ imported: 2, failed: 0 });
    const list = await chats.list({ type: 'personal', ownerId: OWNER }, { limit: 10 });
    expect(list.items.map((item) => [item.chat.title, item.importSource?.harness]).sort()).toEqual([
      ['Gemini · 2026-12-07', 'gemini'], ['Gemini · 2026-12-08', 'gemini'],
    ]);
  });

  it('deduplicates a re-import of the same export', async () => {
    await finished(await upload(exportZip()));
    expect(await finished(await upload(exportZip()))).toMatchObject({ imported: 0, deduplicated: 2 });
    expect((await chats.list({ type: 'personal', ownerId: OWNER }, { limit: 10 })).items).toHaveLength(2);
  });

  it('refuses a part over 8 MiB with 413 and a job id that tries to leave the staging directory with 404', async () => {
    const begun = await app.request('/api/chats/imports/chatgpt', { method: 'POST', body: JSON.stringify({ sizeBytes: 9 * 1024 * 1024 }), headers: { 'content-type': 'application/json' } });
    const { jobId } = await begun.json() as { jobId: string };
    const big = await app.request(`/api/chats/imports/chatgpt/${jobId}/parts/0`, { method: 'PUT', body: Buffer.alloc(8 * 1024 * 1024 + 1),
      headers: { 'content-length': String(8 * 1024 * 1024 + 1) } });
    expect(big.status).toBe(413);
    expect((await app.request('/api/chats/imports/chatgpt/..%2F..%2Fetc')).status).toBe(404);
    expect((await app.request(`/api/chats/imports/chatgpt/${'A'.repeat(32)}`)).status).toBe(404);
  });

  it('answers 503 while growth is off and fails an invalid archive with a typed code', async () => {
    enabled = false;
    expect((await app.request('/api/chats/imports/chatgpt', { method: 'POST', body: '{"sizeBytes":10}', headers: { 'content-type': 'application/json' } })).status).toBe(503);
    enabled = true;
    const jobId = await upload(buildZip([{ name: 'notes.txt', data: 'hello' }]));
    await vi.waitFor(async () => {
      const body = await (await app.request(`/api/chats/imports/chatgpt/${jobId}`)).json() as Record<string, unknown>;
      expect(body).toMatchObject({ state: 'failed', errorCode: 'import_invalid_archive' });
    }, { timeout: 10_000 });
  });

  it('cancels an upload and removes its staged files', async () => {
    const begun = await app.request('/api/chats/imports/chatgpt', { method: 'POST', body: JSON.stringify({ sizeBytes: 100 }), headers: { 'content-type': 'application/json' } });
    const { jobId } = await begun.json() as { jobId: string };
    expect((await app.request(`/api/chats/imports/chatgpt/${jobId}`, { method: 'DELETE' })).status).toBe(204);
    expect(await readdir(join(home, '.cache', 'imports'))).toEqual([]);
  });
});
