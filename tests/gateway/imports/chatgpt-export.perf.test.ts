import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readChatGptExport } from '../../../packages/gateway/src/imports/chatgpt-export-reader.js';
import { buildZip, chatgptConversation } from './zip-fixture.js';

/** Spec 2793 performance budget: a 10k-conversation export in under 60 s with RSS under 256 MiB. */
describe('ChatGPT export reader performance', () => {
  let dir: string;
  let path: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'chatgpt-perf-'));
    // Varied text so the archive compresses like a real export (under the 8x inflate budget).
    const { randomBytes } = await import('node:crypto');
    const json = `[${Array.from({ length: 10_000 }, (_, index) => JSON.stringify(chatgptConversation(`c${index}`,
      Array.from({ length: 12 }, (_, turn) => [turn % 2 ? 'assistant' : 'user', randomBytes(300).toString('base64')] as [string, string])))).join(',')}]`;
    path = join(dir, 'export.zip');
    await writeFile(path, buildZip([{ name: 'conversations.json', data: json }]));
  }, 60_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it('reads 10,000 conversations in under 60 s, growing RSS by less than 256 MiB', async () => {
    globalThis.gc?.();
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const started = performance.now();
    let count = 0;
    for await (const conversation of readChatGptExport(path)) {
      count += conversation.messages.length > 0 ? 1 : 0;
      if (count % 500 === 0) peak = Math.max(peak, process.memoryUsage().rss);
    }
    const seconds = (performance.now() - started) / 1000;
    expect(count).toBe(10_000);
    expect(seconds).toBeLessThan(60);
    expect(peak - baseline).toBeLessThan(256 * 1024 * 1024);
  }, 120_000);
});
