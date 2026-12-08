import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatGptExportError } from '../../../packages/contracts/src/growth/chatgpt-export.js';
import { mapClaudeConversation } from '../../../packages/contracts/src/growth/claude-export.js';
import { readChatExport } from '../../../packages/gateway/src/imports/chatgpt-export-reader.js';
import { buildZip } from './zip-fixture.js';

/** Spec 2793 R-IMP-1: a Claude account export maps to its visible conversation; tool use and thinking stay out. */
function conversation(extra: Record<string, unknown> = {}) {
  return {
    uuid: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', name: 'Plan the launch', created_at: '2026-11-30T10:00:00.000000Z', updated_at: '2026-11-30T10:05:00Z',
    chat_messages: [
      { uuid: 'm1', sender: 'human', text: 'legacy text ignored', content: [{ type: 'text', text: 'Draft a launch plan' }], created_at: '2026-11-30T10:00:00Z', attachments: [], files: [] },
      { uuid: 'm2', sender: 'assistant', text: '', created_at: '2026-11-30T10:00:05Z', attachments: [], files: [],
        content: [{ type: 'thinking', thinking: 'secret reasoning' }, { type: 'tool_use', name: 'web_search', input: {} }, { type: 'text', text: 'Here is the plan.' }] },
      { uuid: 'm3', sender: 'human', text: 'See the brief', content: [], created_at: '2026-11-30T10:01:00Z', attachments: [{ file_name: 'brief.pdf', extracted_content: 'private' }], files: [] },
      { uuid: 'm4', sender: 'system', text: 'hidden', content: [], created_at: '2026-11-30T10:02:00Z' },
    ],
    ...extra,
  };
}

describe('mapClaudeConversation', () => {
  it('keeps human and assistant text in order, counts attachments, and drops thinking, tools and system messages', () => {
    const mapped = mapClaudeConversation(conversation());
    expect(mapped).toMatchObject({ sourceId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', title: 'Plan the launch', skipped: 1, createdAt: '2026-11-30T10:00:00.000Z' });
    expect(mapped.messages.map((message) => [message.key, message.role, message.text, message.attachments])).toEqual([
      ['m1', 'user', 'Draft a launch plan', 0],
      ['m2', 'assistant', 'Here is the plan.', 0],
      ['m3', 'user', 'See the brief', 1],
    ]);
    expect(JSON.stringify(mapped)).not.toMatch(/secret reasoning|web_search|private/);
  });

  it('names an untitled conversation and refuses one without a safe id', () => {
    expect(mapClaudeConversation(conversation({ name: '  ' })).title).toBe('Imported Claude conversation');
    expect(() => mapClaudeConversation(conversation({ uuid: '../x' }))).toThrow(ChatGptExportError);
    expect(() => mapClaudeConversation({ chat_messages: [] })).toThrow(/import_invalid_archive/);
  });
});

describe('readChatExport for a Claude export', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'claude-export-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function collect(path: string) {
    const out = [];
    for await (const item of readChatExport(path, { kind: 'claude_export' })) out.push(item);
    return out;
  }

  it('reads conversations.json from the export .zip, with a source hash per conversation', async () => {
    const path = join(dir, 'export.zip');
    await writeFile(path, buildZip([
      { name: 'users.json', data: '[]' },
      { name: 'conversations.json', data: JSON.stringify([conversation(), conversation({ uuid: '2c5f39cb-3ab2-42e3-994a-1127e4ddb538', name: 'Second' })]) },
    ]));
    const result = await collect(path);
    expect(result.map((item) => item.title)).toEqual(['Plan the launch', 'Second']);
    expect(result[0]!.sourceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads a bare conversations.json the same way', async () => {
    const path = join(dir, 'conversations.json');
    await writeFile(path, JSON.stringify([conversation()]));
    expect((await collect(path)).map((item) => item.messages.length)).toEqual([3]);
  });

  it('refuses a file that is neither a zip nor a JSON array', async () => {
    const path = join(dir, 'notes.txt');
    await writeFile(path, 'hello');
    await expect(collect(path)).rejects.toMatchObject({ code: 'import_invalid_archive' });
  });
});
