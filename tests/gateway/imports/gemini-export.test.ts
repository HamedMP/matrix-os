import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { geminiHtmlToText, groupGeminiActivity } from '../../../packages/contracts/src/growth/gemini-export.js';
import { readChatExport } from '../../../packages/gateway/src/imports/chatgpt-export-reader.js';
import { buildZip } from './zip-fixture.js';

/**
 * Spec 2793 R-IMP-7: a Google Takeout "Gemini Apps" archive (My Activity in
 * JSON) imports as one Chat per UTC day, prompts and answers in order, answer
 * HTML reduced to plain text, non-prompt activity skipped.
 */
function activity(time: string, prompt: string | null, html?: string, extra: Record<string, unknown> = {}) {
  return {
    header: 'Gemini Apps', title: prompt === null ? 'Used Gemini Apps' : `Prompted ${prompt}`, time, products: ['Gemini Apps'],
    ...(html ? { safeHtmlItem: [{ html }] } : {}), ...extra,
  };
}

// Takeout lists newest first.
const ITEMS = [
  activity('2026-12-08T09:05:00.000Z', 'And for dinner?', '<p>Try <b>Ramiro</b> &amp; book ahead.</p>'),
  activity('2026-12-08T09:00:00.000Z', 'Plan a day in Lisbon', '<p>Morning: Alfama.</p><ul><li>Tram 28</li><li>Castle</li></ul>', { attachedFiles: ['map.png'] }),
  activity('2026-12-08T08:00:00.000Z', null),
  activity('2026-12-07T20:00:00.000Z', 'Hello', '<p>Hi!</p>'),
];

describe('groupGeminiActivity / geminiHtmlToText', () => {
  it('reduces answer HTML to text without markup', () => {
    expect(geminiHtmlToText('<p>Try <b>Ramiro</b> &amp; book ahead.</p><script>x()</script>')).toBe('Try Ramiro & book ahead.');
    expect(geminiHtmlToText('<ul><li>Tram 28</li><li>Castle</li></ul>')).toBe('Tram 28\nCastle');
  });

  it('makes one chronological conversation per UTC day and skips non-prompt activity', () => {
    const days = groupGeminiActivity(ITEMS);
    expect(days.map((day) => day.title)).toEqual(['Gemini · 2026-12-08', 'Gemini · 2026-12-07']);
    expect(days[0]!.messages.map((message) => [message.role, message.text, message.attachments])).toEqual([
      ['user', 'Plan a day in Lisbon', 1],
      ['assistant', 'Morning: Alfama.\nTram 28\nCastle', 0],
      ['user', 'And for dinner?', 0],
      ['assistant', 'Try Ramiro & book ahead.', 0],
    ]);
    expect(days[0]!.skipped).toBe(1);
    expect(days[0]!.sourceId).toMatch(/^gemini-2026-12-08$/);
  });
});

describe('readChatExport for a Gemini Takeout', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'gemini-export-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function collect(path: string) {
    const out = [];
    for await (const item of readChatExport(path, { kind: 'gemini_takeout' })) out.push(item);
    return out;
  }

  it('reads My Activity JSON from the Takeout zip (any language folder) and yields one conversation per day', async () => {
    const path = join(dir, 'takeout.zip');
    await writeFile(path, buildZip([
      { name: 'Takeout/archive_browser.html', data: '<html></html>' },
      { name: 'Takeout/Meine Aktivitäten/Gemini-Apps/MyActivity.json', data: JSON.stringify(ITEMS) },
    ]));
    const result = await collect(path);
    expect(result.map((item) => [item.title, item.messages.length])).toEqual([['Gemini · 2026-12-08', 4], ['Gemini · 2026-12-07', 2]]);
    expect(result[0]!.sourceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a Takeout with only the HTML activity file, with a typed error', async () => {
    const path = join(dir, 'takeout.zip');
    await writeFile(path, buildZip([{ name: 'Takeout/My Activity/Gemini Apps/MyActivity.html', data: '<html></html>' }]));
    await expect(collect(path)).rejects.toMatchObject({ code: 'import_invalid_archive' });
  });
});
