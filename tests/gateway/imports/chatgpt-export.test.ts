import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatGptExportError, mapChatGptConversation } from '@matrix-os/contracts/growth';
import { readChatGptExport } from '../../../packages/gateway/src/imports/chatgpt-export-reader.js';
import { isSafeEntryName, openZipArchive } from '../../../packages/gateway/src/imports/zip-reader.js';
import { buildZip, chatgptConversation, realShapedExport, type FixtureEntry } from './zip-fixture.js';
import { deflateRawSync } from 'node:zlib';

/** Spec 2793 D2: a ChatGPT export maps to visible conversations; hostile archives fail with typed errors. */
describe('ChatGPT export reader', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'chatgpt-export-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function zip(entries: FixtureEntry[]): Promise<string> {
    const path = join(dir, `export-${Math.random().toString(36).slice(2)}.zip`);
    await writeFile(path, buildZip(entries));
    return path;
  }

  async function collect(path: string, limits?: Parameters<typeof readChatGptExport>[1]) {
    const out = [];
    for await (const conversation of readChatGptExport(path, limits)) out.push(conversation);
    return out;
  }

  async function codeOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error: unknown) {
      if (error instanceof ChatGptExportError) return error.code;
      throw error;
    }
    return 'no error';
  }

  it('maps a fixture export to its visible conversations in order', async () => {
    const conversations = [
      chatgptConversation('c1', [['user', 'Plan a trip to Lisbon'], ['assistant', 'Day 1: Alfama. [brackets] and "quotes" stay text.']]),
      chatgptConversation('c2', [['user', 'Hi'], ['assistant', 'Hello!']]),
    ];
    const path = await zip([
      { name: 'user.json', data: '{}' },
      { name: 'conversations.json', data: JSON.stringify(conversations, null, 2) },
    ]);
    const result = await collect(path);
    expect(result.map((conversation) => conversation.sourceId)).toEqual(['c1', 'c2']);
    expect(result[0]).toMatchObject({ title: 'Chat c1', messages: [
      { key: 'c1-n0', role: 'user', text: 'Plan a trip to Lisbon', attachments: 0 },
      { key: 'c1-n1', role: 'assistant', text: 'Day 1: Alfama. [brackets] and "quotes" stay text.' },
    ] });
    expect(result[0]!.sourceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives an unchanged conversation the same source hash on re-export and a new one after a new message', async () => {
    const before = chatgptConversation('c1', [['user', 'Hi'], ['assistant', 'Hello']]);
    const after = chatgptConversation('c1', [['user', 'Hi'], ['assistant', 'Hello'], ['user', 'More']]);
    const [first] = await collect(await zip([{ name: 'conversations.json', data: JSON.stringify([before]) }]));
    const [again] = await collect(await zip([{ name: 'conversations.json', data: JSON.stringify([before]) }]));
    const [changed] = await collect(await zip([{ name: 'conversations.json', data: JSON.stringify([after]) }]));
    expect(again!.sourceHash).toBe(first!.sourceHash);
    expect(changed!.sourceHash).not.toBe(first!.sourceHash);
  });

  it('keeps only the branch that ends at current_node and drops hidden, tool and reasoning messages', () => {
    const conversation = chatgptConversation('c1', [['system', 'You are ChatGPT'], ['user', 'Question'], ['assistant', 'Answer']]);
    const mapping = conversation.mapping as Record<string, any>;
    mapping['c1-alt'] = { id: 'c1-alt', parent: 'c1-n1', children: [], message: { id: 'c1-alt', author: { role: 'assistant' }, recipient: 'all', content: { content_type: 'text', parts: ['Abandoned branch'] }, metadata: {} } };
    mapping['c1-n2'].message.content = { content_type: 'multimodal_text', parts: ['Answer', { asset_pointer: 'file-service://x' }] };
    mapping['c1-n3'] = { id: 'c1-n3', parent: 'c1-n2', children: [], message: { id: 'c1-n3', author: { role: 'assistant' }, recipient: 'browser', content: { content_type: 'text', parts: ['search("x")'] }, metadata: {} } };
    mapping['c1-n4'] = { id: 'c1-n4', parent: 'c1-n3', children: [], message: { id: 'c1-n4', author: { role: 'assistant' }, recipient: 'all', content: { content_type: 'thoughts', thoughts: [] }, metadata: {} } };
    const mapped = mapChatGptConversation({ ...conversation, current_node: 'c1-n4' });
    expect(mapped.messages.map((message) => [message.role, message.text, message.attachments])).toEqual([['user', 'Question', 0], ['assistant', 'Answer', 1]]);
    expect(mapped.skipped).toBe(3);
  });

  it('refuses a branch cycle and a conversation without a safe id', () => {
    const cyclic = chatgptConversation('c1', [['user', 'a'], ['user', 'b']]);
    (cyclic.mapping as Record<string, any>)['c1-n0'].parent = 'c1-n1';
    expect(() => mapChatGptConversation(cyclic)).toThrow(ChatGptExportError);
    expect(() => mapChatGptConversation({ ...cyclic, id: '../etc', conversation_id: undefined })).toThrow(/import_invalid_archive/);
  });

  it('fails a zip bomb (lying declared size and ratio budget) with import_too_large', async () => {
    const huge = Buffer.alloc(4 * 1024 * 1024, 0x20);
    const lying = await zip([{ name: 'conversations.json', data: Buffer.concat([Buffer.from('['), huge, Buffer.from(']')]), declaredSize: 10 }]);
    expect(await codeOf(collect(lying))).toBe('import_too_large');
    // Incompressible bytes under the ratio budget, but larger than the entry declares.
    const noise = (await import('node:crypto')).randomBytes(64 * 1024);
    const understated = await zip([{ name: 'conversations.json', data: noise, declaredSize: 1024 }]);
    expect(await codeOf(collect(understated))).toBe('import_too_large');
    // Honest headers, but more than 8x the archive size inflated.
    const ratio = await zip([{ name: 'conversations.json', data: Buffer.concat([Buffer.from('['), huge, Buffer.from(']')]) }]);
    expect(await codeOf(collect(ratio))).toBe('import_too_large');
  });

  it('reads a real-shaped export that compresses about 15x (under the 20x budget)', async () => {
    const json = JSON.stringify(realShapedExport(300, 21));
    const ratio = json.length / deflateRawSync(json).length;
    expect(ratio).toBeGreaterThan(14);
    expect(ratio).toBeLessThan(19);
    const result = await collect(await zip([{ name: 'conversations.json', data: json }]));
    expect(result).toHaveLength(300);
    expect(result[0]!.messages).toHaveLength(10);
  });

  it('fails entry path escapes, absolute paths and encrypted entries with import_invalid_archive', async () => {
    for (const name of ['../conversations.json', '/etc/passwd', 'a/../../b', 'C:/x.json', 'a\\b.json']) {
      expect(isSafeEntryName(name)).toBe(false);
      expect(await codeOf(openZipArchive(await zip([{ name, data: '[]' }])))).toBe('import_invalid_archive');
    }
    expect(await codeOf(openZipArchive(await zip([{ name: 'conversations.json', data: '[]', encrypted: true }])))).toBe('import_invalid_archive');
    expect(isSafeEntryName('nested/conversations.json')).toBe(true);
  });

  it('fails more than the archive size limit and more than the conversation limit with import_too_large', async () => {
    const path = await zip([{ name: 'conversations.json', data: JSON.stringify([chatgptConversation('c1', [['user', 'hi']])]) }]);
    expect(await codeOf(collect(path, { limits: { maxArchiveBytes: 100 } }))).toBe('import_too_large');
    const many = Array.from({ length: 4 }, (_, index) => chatgptConversation(`c${index}`, [['user', 'hi']]));
    const manyPath = await zip([{ name: 'conversations.json', data: JSON.stringify(many) }]);
    expect(await codeOf(collect(manyPath, { limits: { maxConversations: 3 } }))).toBe('import_too_large');
  });

  it('fails a file that is not an export, or truncated JSON, with import_invalid_archive', async () => {
    const notZip = join(dir, 'x.zip');
    await writeFile(notZip, 'hello');
    expect(await codeOf(collect(notZip))).toBe('import_invalid_archive');
    expect(await codeOf(collect(await zip([{ name: 'chat.html', data: '<html>' }])))).toBe('import_invalid_archive');
    expect(await codeOf(collect(await zip([{ name: 'conversations.json', data: '[{"id":"c1"' }])))).toBe('import_invalid_archive');
  });

  it('stops between conversations when cancelled', async () => {
    const many = Array.from({ length: 5 }, (_, index) => chatgptConversation(`c${index}`, [['user', 'hi']]));
    const path = await zip([{ name: 'conversations.json', data: JSON.stringify(many) }]);
    const controller = new AbortController();
    const seen: string[] = [];
    for await (const conversation of readChatGptExport(path, { signal: controller.signal })) {
      seen.push(conversation.sourceId);
      if (seen.length === 2) controller.abort();
    }
    expect(seen).toEqual(['c0', 'c1']);
  });
});
